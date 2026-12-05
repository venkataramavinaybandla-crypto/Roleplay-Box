# Role: FastAPI gateway factory, config loader, auth/rate middleware, plugins, and /health.
# Inputs: Environment settings, optional injected http/verifier/plugins_dir, HTTP requests.
# Output: Configured FastAPI application with /health, CORS, error handlers, and plugins.
# Threats: Wildcard CORS, startup crash from bad plugins, secret leakage in logs/errors.
# Stack: asyncio, contextlib, dataclasses, importlib.util, inspect, logging, os, pathlib, time, uuid, fastapi, httpx, auth, gpulock, limits
from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from dataclasses import dataclass
import importlib.util
import inspect
import logging
import os
from pathlib import Path
import time
from typing import Any, Callable, Mapping
import uuid

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
import httpx

from auth import SupabaseVerifier, bearer_from_header
from gpulock import GpuLock
from limits import GatewayError, MAX_BODY_BYTES, RateLimiter, UserSlots

logger = logging.getLogger("roleplay_box_gateway")


class ConfigError(RuntimeError):
    pass


@dataclass(frozen=True)
class Settings:
    supabase_url: str
    supabase_anon_key: str
    allowed_origins: tuple[str, ...]
    model_alias: str = "base"
    llama_url: str = "http://127.0.0.1:8081"
    streaming_ok: bool = True
    tunnel: str = "ngrok"
    rate_per_min: int = 20
    user_concurrency: int = 1
    ip_rate_per_min: int = 60
    auth_fail_per_min: int = 10
    gpu_max_queue: int = 8
    gpu_wait_timeout_s: float = 60.0

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> "Settings":
        src = env if env is not None else os.environ
        url = (src.get("SUPABASE_URL") or "").strip()
        if not url.startswith("https://"):
            raise ConfigError("SUPABASE_URL must be set and start with https://")

        anon = (src.get("SUPABASE_ANON_KEY") or "").strip()
        if not anon:
            raise ConfigError("SUPABASE_ANON_KEY must be set")

        raw_origins = src.get("ALLOWED_ORIGINS") or ""
        origins = tuple(o.strip() for o in raw_origins.split(",") if o.strip())
        if "*" in origins:
            raise ConfigError("ALLOWED_ORIGINS must not contain '*'")

        return cls(
            supabase_url=url,
            supabase_anon_key=anon,
            allowed_origins=origins,
            model_alias=(src.get("MODEL_ALIAS") or "base").strip() or "base",
            llama_url=(src.get("LLAMA_URL") or "http://127.0.0.1:8081").rstrip("/"),
            streaming_ok=(src.get("STREAMING_OK") or "1").strip() != "0",
            tunnel=(src.get("TUNNEL") or "ngrok").strip(),
            rate_per_min=int(src.get("RATE_PER_MIN") or 20),
            user_concurrency=int(src.get("USER_CONCURRENCY") or 1),
            ip_rate_per_min=int(src.get("IP_RATE_PER_MIN") or 60),
            auth_fail_per_min=int(src.get("AUTH_FAIL_PER_MIN") or 10),
            gpu_max_queue=int(src.get("GPU_MAX_QUEUE") or 8),
            gpu_wait_timeout_s=float(src.get("GPU_WAIT_TIMEOUT_S") or 60),
        )


def client_ip(request: Request) -> str:
    cf_ip = request.headers.get("cf-connecting-ip")
    if cf_ip and cf_ip.strip():
        return cf_ip.strip()
    xff = request.headers.get("x-forwarded-for")
    if xff:
        first = xff.split(",")[0].strip()
        if first:
            return first
    return request.client.host if request.client else "unknown"


class GatewayContext:
    def __init__(
        self,
        settings: Settings,
        http: httpx.AsyncClient,
        verifier: Any,
    ) -> None:
        self.settings = settings
        self.http = http
        self.verifier = verifier
        self.gpu = GpuLock(
            max_queue=settings.gpu_max_queue,
            wait_timeout_s=settings.gpu_wait_timeout_s,
        )
        self.user_limiter = RateLimiter(settings.rate_per_min, max(1, settings.rate_per_min))
        self.ip_limiter = RateLimiter(settings.ip_rate_per_min, max(1, settings.ip_rate_per_min))
        self.auth_fail_limiter = RateLimiter(settings.auth_fail_per_min, max(1, settings.auth_fail_per_min))
        self.user_slots = UserSlots(settings.user_concurrency)
        self.capabilities: dict[str, Any] = {"text": False, "tts": False, "image": False}
        self.input_filters: list[Callable[..., Any]] = []
        self.output_filters: list[Callable[[str], Any]] = []
        self.job_handlers: dict[str, Callable[[dict[str, Any]], Any]] = {}
        self.startup_hooks: list[Callable[[], Any]] = []
        self.shutdown_hooks: list[Callable[[], Any]] = []
        self.plugin_errors: list[dict[str, str]] = []

    def add_input_filter(self, fn: Callable[..., Any]) -> None:
        self.input_filters.append(fn)

    def add_output_filter(self, factory: Callable[[str], Any]) -> None:
        self.output_filters.append(factory)

    def register_job_handler(self, kind: str, handler: Callable[[dict[str, Any]], Any]) -> None:
        if not isinstance(kind, str) or not kind.strip():
            raise ValueError("Job handler kind must be a non-empty string")
        if not callable(handler):
            raise TypeError("Job handler must be callable")
        self.job_handlers[kind.strip()] = handler
        if "job_kinds" in self.capabilities:
            self.capabilities["job_kinds"] = sorted(self.job_handlers.keys())

    def add_startup_hook(self, fn: Callable[[], Any]) -> None:
        self.startup_hooks.append(fn)

    def add_shutdown_hook(self, fn: Callable[[], Any]) -> None:
        self.shutdown_hooks.append(fn)

    async def require_user(self, request: Request) -> str:
        ip = client_ip(request)
        token = bearer_from_header(request.headers.get("authorization"))
        try:
            uid = await self.verifier.verify(token)
        except GatewayError as exc:
            if exc.code == "unauthorized":
                ok, retry = self.auth_fail_limiter.check(ip)
                if not ok:
                    raise GatewayError(
                        "rate_limited",
                        "Too many failed auth attempts.",
                        429,
                        headers={"Retry-After": str(retry)},
                    ) from exc
            raise

        request.state.user_id = uid
        ok, retry = self.user_limiter.check(uid)
        if not ok:
            raise GatewayError(
                "rate_limited",
                "Rate limit exceeded.",
                429,
                headers={"Retry-After": str(retry)},
            )
        return uid


def _load_plugins(app: FastAPI, ctx: GatewayContext, plugins_dir: Path) -> None:
    if not plugins_dir.is_dir():
        return
    for path in sorted(plugins_dir.glob("*.py")):
        if path.name.startswith("_"):
            continue
        mod_name = f"rpb_plugin_{path.stem}"
        try:
            spec = importlib.util.spec_from_file_location(mod_name, path)
            if spec is None or spec.loader is None:
                raise ImportError("No module spec")
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            caps = mod.register(app, ctx)
            if isinstance(caps, dict):
                for k, v in caps.items():
                    key = str(k)
                    ctx.capabilities[key] = list(v) if isinstance(v, list) else bool(v)
        except Exception as exc:
            err_name = type(exc).__name__
            logger.warning("Plugin %s failed: %s", path.name, err_name)
            ctx.plugin_errors.append({"plugin": path.name, "error": err_name})


def create_app(
    settings: Settings | None = None,
    *,
    http: httpx.AsyncClient | None = None,
    verifier: Any = None,
    plugins_dir: Path | str | None = None,
) -> FastAPI:
    cfg = settings if settings is not None else Settings.from_env()
    owns_http = http is None
    shared_http = http if http is not None else httpx.AsyncClient()
    active_verifier = (
        verifier
        if verifier is not None
        else SupabaseVerifier(cfg.supabase_url, cfg.supabase_anon_key, shared_http)
    )
    ctx = GatewayContext(cfg, shared_http, active_verifier)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        for hook in ctx.startup_hooks:
            res = hook()
            if inspect.isawaitable(res):
                await res
        try:
            yield
        finally:
            for hook in ctx.shutdown_hooks:
                try:
                    res = hook()
                    if inspect.isawaitable(res):
                        await res
                except Exception as exc:
                    logger.warning("Shutdown hook failed: %s", type(exc).__name__)
            if owns_http:
                await shared_http.aclose()

    app = FastAPI(title="Roleplay Box Gateway", lifespan=lifespan)
    app.state.ctx = ctx

    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(cfg.allowed_origins),
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "ngrok-skip-browser-warning"],
        allow_credentials=False,
        max_age=600,
    )

    @app.middleware("http")
    async def access_and_size_middleware(request: Request, call_next):
        req_id = uuid.uuid4().hex[:8]
        start = time.monotonic()
        if request.method == "POST":
            cl = request.headers.get("content-length")
            if cl is not None:
                try:
                    if int(cl) > MAX_BODY_BYTES:
                        return JSONResponse(
                            {"error": {"code": "too_large", "message": "Request body too large."}},
                            status_code=413,
                        )
                except ValueError:
                    pass

        response = await call_next(request)
        ms = int((time.monotonic() - start) * 1000)
        uid = getattr(request.state, "user_id", "-")
        short_uid = uid[:8] if isinstance(uid, str) and uid != "-" else "-"
        logger.info("%s %s %s %s %s %dms", req_id, short_uid, request.method, request.url.path, response.status_code, ms)
        return response

    @app.exception_handler(GatewayError)
    async def gateway_error_handler(_request: Request, exc: GatewayError):
        return JSONResponse(
            {"error": {"code": exc.code, "message": exc.message}},
            status_code=exc.status,
            headers=exc.headers,
        )

    @app.exception_handler(Exception)
    async def generic_error_handler(_request: Request, exc: Exception):
        logger.exception("Unhandled gateway error: %s", type(exc).__name__)
        return JSONResponse(
            {"error": {"code": "internal", "message": "Internal gateway error."}},
            status_code=500,
        )

    health_cache: dict[str, Any] = {"ok": False, "expires": 0.0}

    @app.get("/health")
    async def health(request: Request):
        ok_ip, retry = ctx.ip_limiter.check(client_ip(request))
        if not ok_ip:
            raise GatewayError("rate_limited", "Too many requests.", 429, headers={"Retry-After": str(retry)})

        now = time.monotonic()
        if now >= health_cache["expires"]:
            probe_ok = False
            try:
                resp = await ctx.http.get(f"{cfg.llama_url}/health", timeout=1.5)
                probe_ok = resp.status_code == 200
            except Exception:
                probe_ok = False
            health_cache["ok"] = probe_ok
            health_cache["expires"] = now + 3.0

        text_ok = bool(ctx.capabilities.get("text")) and bool(health_cache["ok"])
        caps: dict[str, Any] = {
            **{k: (list(v) if isinstance(v, list) else bool(v)) for k, v in ctx.capabilities.items()},
            "text": text_ok,
            "tts": bool(ctx.capabilities.get("tts")),
            "image": bool(ctx.capabilities.get("image")),
        }
        gpu_status = ctx.gpu.status()
        return {
            "ok": text_ok,
            "service": "roleplay-box-gateway",
            "models": [cfg.model_alias],
            "capabilities": caps,
            "streaming": cfg.streaming_ok,
            "busy": gpu_status["busy"],
            "queued": gpu_status["queued"],
        }

    p_dir = Path(plugins_dir) if plugins_dir is not None else Path(__file__).resolve().parent / "plugins"
    _load_plugins(app, ctx, p_dir)
    return app

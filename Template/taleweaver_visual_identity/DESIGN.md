---
name: TALEWEAVER Visual Identity
colors:
  surface: '#121318'
  surface-dim: '#121318'
  surface-bright: '#38393f'
  surface-container-lowest: '#0d0e13'
  surface-container-low: '#1a1b21'
  surface-container: '#1e1f25'
  surface-container-high: '#292a2f'
  surface-container-highest: '#34343a'
  on-surface: '#e3e1e9'
  on-surface-variant: '#c6c6cc'
  inverse-surface: '#e3e1e9'
  inverse-on-surface: '#2f3036'
  outline: '#909096'
  outline-variant: '#46464b'
  surface-tint: '#c4c6d2'
  primary: '#ffffff'
  on-primary: '#2d303a'
  primary-container: '#e0e2ef'
  on-primary-container: '#61646f'
  inverse-primary: '#5b5e69'
  secondary: '#a7cdd8'
  on-secondary: '#0d353e'
  secondary-container: '#274c55'
  on-secondary-container: '#96bbc6'
  tertiary: '#ffffff'
  on-tertiary: '#392f21'
  tertiary-container: '#f2e0cb'
  on-tertiary-container: '#6f6252'
  error: '#ffb4ab'
  on-error: '#690005'
  error-container: '#93000a'
  on-error-container: '#ffdad6'
  primary-fixed: '#e0e2ef'
  primary-fixed-dim: '#c4c6d2'
  on-primary-fixed: '#181b24'
  on-primary-fixed-variant: '#434751'
  secondary-fixed: '#c3e9f5'
  secondary-fixed-dim: '#a7cdd8'
  on-secondary-fixed: '#001f26'
  on-secondary-fixed-variant: '#274c55'
  tertiary-fixed: '#f2e0cb'
  tertiary-fixed-dim: '#d5c4b0'
  on-tertiary-fixed: '#231a0d'
  on-tertiary-fixed-variant: '#504536'
  background: '#121318'
  on-background: '#e3e1e9'
  surface-variant: '#34343a'
typography:
  headline-xl:
    fontFamily: Newsreader
    fontSize: 3rem
    fontWeight: '400'
    lineHeight: 3.5rem
    letterSpacing: -0.015em
  headline-lg:
    fontFamily: Newsreader
    fontSize: 2rem
    fontWeight: '400'
    lineHeight: 2.5rem
  headline-lg-mobile:
    fontFamily: Newsreader
    fontSize: 1.5rem
    fontWeight: '400'
    lineHeight: 2rem
  headline-md:
    fontFamily: Newsreader
    fontSize: 1.25rem
    fontWeight: '500'
    lineHeight: 1.75rem
  body-lg:
    fontFamily: Inter
    fontSize: 1rem
    fontWeight: '400'
    lineHeight: 1.6rem
  body-narrative:
    fontFamily: Inter
    fontSize: 0.9375rem
    fontWeight: '400'
    lineHeight: 1.6rem
  body-sm:
    fontFamily: Inter
    fontSize: 0.875rem
    fontWeight: '400'
    lineHeight: 1.4rem
  label-md:
    fontFamily: Inter
    fontSize: 0.8125rem
    fontWeight: '500'
    lineHeight: 1rem
  label-sm:
    fontFamily: Inter
    fontSize: 0.75rem
    fontWeight: '500'
    lineHeight: 0.95rem
rounded:
  sm: 0.125rem
  DEFAULT: 0.25rem
  md: 0.375rem
  lg: 0.5rem
  xl: 0.75rem
  full: 9999px
spacing:
  gutter: 1rem
  gutter-desktop: 1.5rem
  margin: 1rem
  margin-desktop: 2rem
  space-xs: 0.25rem
  space-sm: 0.5rem
  space-md: 0.875rem
  space-lg: 1.25rem
  space-xl: 2rem
---

## Brand & Style

This design system establishes a quiet, atmospheric sanctuary for sustained SFW literary roleplay. Taking cues from calm, dense reading environments and structured narrative interfaces, the platform operates on severe visual restraint: UI elements recede completely into deep matte obsidian, allowing character illustration and prose to command attention. 

The aesthetic is grounded, tactile, and literary. It avoids gamified neon glows, purple gradients, and aggressive visual noise. By pairing an editorial display serif with utilitarian sans-serif typography, the interface reads as a dedicated writing atelier and responsive codex. Interactivity is subtle, tactile, and deliberate, prioritizing long-session reading comfort, zero eye strain, and uninterrupted immersion.

## Colors

The palette operates under absolute chromatic restraint. Surfaces are non-reflective and deep; accents are restricted to metallic sheens and calibrated icy rings.

- **Jet Black (`#050507`)**: The foundational canvas base. Provides infinite, non-distracting depth beneath all panels.
- **Panel Black (`#0D0E13`)**: Architectural containers, cards, message bubbles, and sidebars. Defined against the canvas via structural hairline strokes (`#1A1C24`).
- **Pearl White (`#F2EFE9`)**: Primary text, speech dialogue, and high-clarity titles. Warm, organic, and readable over extended sessions.
- **Mist (`#9A9DAB`)**: Narrative actions, secondary metadata, timestamps, character tags, and field placeholders.
- **Snow Alloy (`#E6E8F5`)**: Primary CTAs and active hairline selections. Carries a matte, brushed-metallic quality without garish sheen.
- **Arctic Halo (`#CDF3FF`)**: Reserved exclusively for active indicators: the character status halo, search focus ring, avatar streaming ring, and currently selected chat message outline.
- **Glaucous (`#7389CC`)**: Strictly applied as an ambient sub-15% diffused ring aura behind Arctic Halo elements. It is never used as fill or text color.

No purple-blue gradients, neon fills, or saturated interface chrome are permitted. Character portraits and scene artwork provide all ambient color.

## Typography

Typography establishes immediate distinction between character speech, narrative exposition, and utility chrome:

- **Headlines (`Newsreader`)**: Reserved for platform branding, character codex profiles, and main chapter titles. Rendered in balanced sentence case with organic optical kerning.
- **Dialogue (`Inter Regular`, 16px / line-height 1.6)**: Rendered in high-contrast Pearl White (`#F2EFE9`) for effortless, long-form reading.
- **Narration and Action Prose (`Inter Italic`, 15–16px / line-height 1.6)**: Rendered in muted Pearl White mixed down toward Mist (`#9A9DAB`), providing visual separation between world-building and character dialogue without relying on disjointed typefaces.
- **Interface & Metadata (`Inter Medium`, 12–13px)**: Monospaced quirks and mechanical tracking gymnastics are excluded. Labels use plain, human sentence casing with strict vertical metric alignment.

## Layout & Spacing

The layout is built around dense, distraction-free horizontal bands and fixed panels:

- **Structure**: A fixed 280px left rail (character roster, recent logs), an expansive central reading transcript with a bounded maximum width of 768px for optimal reading line length, and an optional 320px collapsible contextual pane (persona stats, inventory, scene memory).
- **Rhythm**: Density is calibrated around compact 4px increments. Spacing is tight around metadata and tags (`space-xs` to `space-sm`) and generous around narrative paragraph breaks (`space-md` to `space-lg`) to ensure rhythmic cadence in reading.
- **Breakpoints**: 
  - **Desktop (1024px+)**: Tri-pane arrangement with persistent navigation and active context.
  - **Tablet (768px - 1023px)**: Left rail collapses to a condensed rail; contextual panel moves into an on-demand drawer.
  - **Mobile (<768px)**: Canvas collapses to a single full-bleed fluid transcript column with a bottom docked action strip and overlay drawers.

## Elevation & Depth

Depth is defined strictly through flat surface layers and precision borders, completely omitting ambient blur shadows and skeuomorphic gradients.

1. **Base Layer (`#050507`)**: The bottom viewport plane.
2. **Structural Panels (`#0D0E13`)**: Sidebars, top header strips, and docked composer panels. Outlined with a precise 1px solid hairline stroke of `#1A1C24`.
3. **Card & Message Surfaces (`#0D0E13`)**: Nested within panels or against the base. Separated entirely by structural borders (`#1A1C24`) rather than shadow elevation.
4. **Active & Focus Overlays**: Focus and selection are communicated via a 1px inner hairline stroke of Arctic Halo (`#CDF3FF`) accompanied by a subtle 0 0 12px blur halo of Glaucous (`#7389CC`) locked at 12% opacity.

## Shapes

The interface adopts a disciplined, quiet architectural contour (`roundedness: 1`):

- **Corners**: Base containers, action buttons, message bubbles, and text fields use a subtle 0.25rem (4px) corner radius. Structural cards and larger overlays use 0.5rem (8px). 
- **Avatars**: Character representations employ a disciplined circle crop with an exact 1px structural inset border to anchor portrait artwork cleanly against Panel Black surfaces.
- **Pill Shapes**: Strictly disallowed. Button geometry remains crisply rectangular with soft bevel-like corners to reinforce the physical, bound-book aesthetic.

## Components

### Buttons
- **Primary**: Background in brushed Snow Alloy (`#E6E8F5`), text in Jet Black (`#050507`), font weight 500, radius 4px. Hover shifts slightly toward pure white with an immediate 150ms ease. Focus states add a 1px Arctic Halo ring.
- **Secondary / Ghost**: Background transparent, border 1px solid `#1A1C24`, text in Mist (`#9A9DAB`). On hover, text brightens to Pearl White (`#F2EFE9`) and border transitions to `#2E3240`.

### Character Cards & Roster Items
- Rectangular cards in Panel Black (`#0D0E13`) with 1px border `#1A1C24`.
- Left-aligned thumbnail with 4px radius; character name in Pearl White (`#F2EFE9`), scenario summary and metadata tags in Mist (`#9A9DAB`).
- Selected state activates a 1px Arctic Halo (`#CDF3FF`) perimeter border with a sub-15% Glaucous ambient edge glow.

### Chat Transcript & Dialogue Bubbles
- **User Message**: Subtle Panel Black background (`#0D0E13`) offset with a top-left aligned indicator; text in Pearl White.
- **AI Character Response**: Panel Black base surface with no fill contrast, anchored solely by a hairline left border (`#1A1C24`). Speech is set in 16px Inter regular (`#F2EFE9`); world-actions and descriptions are formatted in 15.5px Inter italic (`#9A9DAB`).
- **Streaming State**: Avatar ring pulses with a hairline 1px Arctic Halo ring surrounded by a 12% Glaucous haze.

### Inputs & Composer
- Docked panel container in `#0D0E13` with top border `#1A1C24`.
- Text area uses a transparent background, caret in Arctic Halo (`#CDF3FF`), and placeholder in Mist (`#9A9DAB`).
- Focused container transitions its border cleanly to `#2E3240` without abrupt glowing flashes.

### Chips & Filter Tags
- Compact 24px height, background transparent, border 1px solid `#1A1C24`, text in Mist (`#9A9DAB`).
- Active state transitions background to `#1A1C24` and text to Pearl White (`#F2EFE9`).
# 04 UI/UX Design Brief

## Audience and tone
Customers on phones, evaluators on laptops. Plain, calm, functional. It should read like a logistics tool.

## Hard bans
No purple gradients. No pill-shaped buttons. No fake reviews, metrics or customer counters. No vague hero text. No emoji icons. No em dashes. No heavy scroll animation. No cursor animation. No AI-looking photos or filler copy. No "made with AI" builder badge.

## Foundations
| Item | Value |
|---|---|
| Background / surface | #FAF9F7 / #FFFFFF |
| Text / muted | #1C1B1A / #5C5955 |
| Action | #C8321F (tomato red) |
| Success / warning | #1F6B3A / #8A5A00 |
| Border | 1px #DDD8D1 |
| Radius | 4px everywhere |
| Font | System UI stack; monospace for ids |
| Type sizes | 14, 16, 20, 28 px |
| Spacing | 4, 8, 16, 24, 40 px |
| Icons | None, or one SVG set used only where it aids meaning |
| Motion | Only the rider marker moves; respect reduced motion |

## Screens
**Home.** Headline: "Order dispatch and live tracking for food delivery." One sentence: "Ready orders are offered to the nearest free rider, and customers follow the delivery live." Buttons: Sign in, API docs. No stats.

**Sign in.** Labelled email and password fields, one button, inline error.

**My orders.** Rows with short id, status, total in rupees, time. Empty: "You have no orders yet."

**Tracking.** Status steps as a vertical list, ETA with "Estimated", a simple SVG plot showing restaurant, rider and drop (no paid map), question box with answer. On phones it is one column.

**Privacy and Terms.** Plain text, 65 characters per line. Footer links on every page.

## States and accessibility
Each button: default, focus, disabled, loading. Visible 2px focus ring. Status is always written as text, never colour alone. Touch targets 44px. Live region announces status changes. Tab title and favicon on every page.

# Design

Patch looks like Palouse, because they're one family. Palouse's [design system](https://github.com/StudioPalouse/palouse/blob/main/docs/design-system.md) has the reasons and the full rules. This page covers how Patch applies them. The values are in `src/web/styles.css`.

- The sidebar is night, a near-black green, in both themes. Put `night` on anything that sits in it, and the palette inside turns dark.
- `accent` field green is for the main action. `wheat` marks the page you're on in the sidebar and is never a button.
- Surfaces are solid. No blur, gradients or shadows, except under menus that open over the page.
- Corners are 2px on controls and tags, and 4px on cards and tables. Only dots, switches, progress bars and step numbers are round.
- IBM Plex Sans at 400, 500 and 600. Nothing is smaller than 13px, except inside a logo tile or chart. Labels are in sentence case, never all caps.
- A status always has a word as well as a color.
- Dark mode remaps the palette, so use the palette's names and don't add `dark:` variants.

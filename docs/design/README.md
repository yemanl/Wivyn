# Native design

The window is a reading and working surface for one owner. The [product principles](../PRODUCT.md)
guide visual choices. Use Simplified Chinese for interface copy and keep recognizable technical names.
Keep the agent's learned personality independent of the visual language.

## Tokens

[Theme.swift](../../apps/macos/Wivyn/Theme.swift) owns typography, palette and dimensions.
Use semantic roles in both themes. Build shared components from native controls and
[Controls.swift](../../apps/macos/Wivyn/Controls.swift). Follow [the feature map](../../.wivyn/feature-map.json)
for surface names. Check keyboard navigation, selection, input methods and focus when changing controls.

## Window and reading

- Keep the system window buttons. Measure their actual bounds when positioning the sidebar toggle.
  Center the title across the whole page and keep its baseline steady during full-screen changes.
  Use intrinsic size, safe areas and measured relationships. Avoid guessed offsets and empty toolbar items.
- Preserve a quiet column for conversation. Keep the title smaller than the body. Use the lacquer
  shuttle and ink at its tips for conversation state. Settings and mind pages use plain titles.
- Keep the ASCII wisteria on empty surfaces, clear of transcripts. The flower and the phrase
  *Grows with you* carry the identity. Leave the retired mascot out of the app.
- Check mixed Chinese and Latin text, code, tables, wrapping and text selection. A streaming update
  should respect the owner's reading position.

## Motion

Use [Motion.swift](../../apps/macos/Wivyn/Motion.swift) for transitions. Give immediate feedback on
hover, focus and press. Bring content into focus gently. Keep exits short and state changes legible
without movement. Respect Reduce Motion and stop unnecessary drawing in background windows.

藤序 marks work across sidebar rows with a shared clock. 凝星 V · 浮游 marks live activity in the
transcript. Keep their roles distinct. Inspect the title's Metal effect in a real window capture.
The app's own snapshot path can miss it.

## Acceptance

Use [sample mode](../guides/getting-started.md) for repeatable states and real mode for interaction,
latency and recovery. Verify light and dark appearance, keyboard access and reduced motion.
Only the owner accepts the experience in the running app.

## Historical artwork

The [early visual study](wisteria-elements.html) and [runtime sketch](runtime-sketch.tldraw)
preserve the original design explorations. For current layout and native components use the rules above.

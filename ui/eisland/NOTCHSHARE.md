# eIsland with NotchShare collaboration

Copyright (C) 2026-present JNTMTMTM
Copyright (C) 2026-present pyisland.com
Original author: JNTMTMTM https://github.com/JNTMTMTM

Based on upstream commit `2c19990e7f902546549b29a4fb8071fc28982b58` (version 27.0.1). The original LICENSE, README, source headers and visible author/about screen remain. This derived interface retains GPL-3.0-or-later and the upstream Section 7(b) attribution terms; the parent repository's original-code MIT notice does not replace them.

NotchShare changes:

- Original application, renderer, themes, fonts, shell, transitions and round launcher retained. Added the `notchShare` round application entry with translations in all four upstream locales.
- v28 replaces the v27 shadow-root/legacy five-tab embedding with native React views. The collaboration application uses original settings sidebar, panels, cards, fields, navigation and theme tokens. No legacy outer shell or stylesheet is mounted. Existing credential/captcha workflows retain their validated logic and receive scoped feature styles.
- A native Settings sidebar section and searchable entries manage KVM, mirrored screen layout, clipboard, RDP, server modules, startup and signed updates. The original Update page delegates to the same signed updater; original autostart preferences use the existing candidate startup entry.
- All sizes and transitions remain owned by the upstream state machine: notch 260x42 / 500x60 / 860x150 / 860x400 DIP; pill follows the original height variants, DPI and scale settings. Feature navigation never resizes the outer window. Input/dialog holds do not overwrite the upstream UI lock.
- Existing NotchShare core, identity, paired devices, system keychain and signed updater are reused in the same Electron process. No second collaboration core is launched.
- Electron sandbox remains enabled. The upstream updater is disabled for this derived application; it cannot overwrite the NotchShare fork.
- Windows-only native imports are guarded on UOS. Missing optional native helpers return unavailable states, not demonstration values. Native Windows plugin compilation and UOS equivalents are tracked separately; retaining an original page does not assert every external service/native feature is fully ported.
- Original private AI agent configuration is not read automatically by this integration. No upstream cloud service, website code or server-side agent prompt is changed.
- Six alert audio masters stay unchanged under `src/renderer/public/audio`. Their packaging variants under `notchshare-resources` use 48kHz PCM16 with the same channels and duration, replacing unnecessarily large 192kHz float runtime files. Hashes and durations are recorded in `audio-manifest.json`.

Build via the parent repository's `pnpm build`; this uses the pinned upstream lock file with install scripts disabled. Native dependencies remain separate build work. Runtime packaging selects actual main/worker dependencies and retains their notices; original source is available in this repository. Public redistribution requires a complete corresponding-source and dependency-license delivery.

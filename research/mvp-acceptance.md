# Browser MVP acceptance — 2026-12-05

Preview scope: parked vehicle, synthetic 1280×720 video only. No camera, no screen capture, no vehicle controls. QR generated locally by server; one-time random code in URL fragment; role tokens in memory; incremental ICE; explicit cancellation; bounded in-memory sessions and candidate storage. Browser E2E uses two isolated Chromium contexts and verifies actual advancing video; not Tesla or Safari.

Release gates: unit/integration, browser E2E, Pages deployment, Render version /health, real QR scan and 720p reception on parked car. No physical test until automated gates pass. Direct ICE uses free Cloudflare STUN. Relay not enabled: Cloudflare TURN shares a 1,000 GB/month free allowance but charges $0.05/GB beyond it (https://developers.cloudflare.com/realtime/turn/faq/). Do not activate billed service without explicit approval or a verified hard zero-cost cap. Render free spins down and loses in-memory sessions; see https://render.com/docs/free. No guaranteed LTE-to-LTE connection yet.

Native scope: iOS 18 target requires a separately signed ReplayKit broadcast upload extension and native WebRTC sender, user consent and physical device testing. See https://developer.apple.com/documentation/replaykit. Do not claim browser animation is iPhone screen mirroring. No paid distribution or signing purchased.

Known limitations: Chrome E2E opens QR link from API response; physical camera scan and Safari interoperability remain unverified. Retry requires a fresh QR after cancellation. No TURN or ICE restart across network changes yet. Dependency versions are pinned directly, lockfile not yet generated.

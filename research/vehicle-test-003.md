# Vehicle test 003 / media

User-reported physical Tesla test: HLS works; 720p works; 1080p stutters; 4K error. No per-resolution telemetry or error code supplied. HLS test was native VOD, not live or adaptive streaming. Baseline 720p H264; 1080p experimental; 4K diagnostic only. Proposed mirroring profile 720p30 with 480p fallback, not yet validated. 5% dropped-frame threshold is an engineering heuristic, not a vehicle limit.

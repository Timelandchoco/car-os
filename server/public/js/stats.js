// Сводка входящего видео из getStats(). В отчёт не попадают IP-адреса, SDP и токены.

const ROUTE_LABEL = { host: 'напрямую', srflx: 'напрямую через NAT', prflx: 'напрямую через NAT', relay: 'через TURN' };

export class VideoStats {
  constructor(pc) {
    this.pc = pc;
    this.previous = null;
  }

  async sample() {
    const report = await this.pc.getStats();
    let inbound = null;
    let transport = null;
    let pair = null;
    for (const stat of report.values()) {
      if (stat.type === 'inbound-rtp' && stat.kind === 'video') inbound = stat;
      else if (stat.type === 'transport' && stat.selectedCandidatePairId) transport = stat;
    }
    if (transport) pair = report.get(transport.selectedCandidatePairId);
    if (!pair) {
      // Safari и Firefox не всегда заполняют transport.selectedCandidatePairId.
      for (const stat of report.values()) {
        if (stat.type === 'candidate-pair' && stat.state === 'succeeded' && (stat.nominated || stat.selected)) pair = stat;
      }
    }

    const out = { at: Date.now() };
    if (inbound) {
      const codec = inbound.codecId ? report.get(inbound.codecId) : null;
      Object.assign(out, {
        width: inbound.frameWidth ?? null,
        height: inbound.frameHeight ?? null,
        fps: inbound.framesPerSecond ?? null,
        codec: codec?.mimeType?.replace('video/', '') ?? null,
        framesDecoded: inbound.framesDecoded ?? 0,
        framesDropped: inbound.framesDropped ?? 0,
        freezes: inbound.freezeCount ?? 0,
        packetsLost: inbound.packetsLost ?? 0,
        decoder: inbound.decoderImplementation ?? null,
        bytes: inbound.bytesReceived ?? 0,
        kbps: null,
      });
      const prev = this.previous;
      if (prev?.bytes !== undefined && out.at > prev.at) {
        out.kbps = Math.max(0, Math.round(((out.bytes - prev.bytes) * 8) / (out.at - prev.at)));
      }
    }
    if (pair) {
      out.rttMs = pair.currentRoundTripTime !== undefined ? Math.round(pair.currentRoundTripTime * 1000) : null;
      out.local = report.get(pair.localCandidateId)?.candidateType ?? null;
      out.remote = report.get(pair.remoteCandidateId)?.candidateType ?? null;
      out.protocol = report.get(pair.localCandidateId)?.protocol ?? null;
      out.route = out.local === 'relay' || out.remote === 'relay' ? 'relay' : out.local;
    }
    this.previous = out;
    return out;
  }
}

export function describe(s) {
  const parts = [];
  if (s.width && s.height) parts.push(`${s.width}×${s.height}`);
  if (s.fps != null) parts.push(`${Math.round(s.fps)} к/с`);
  if (s.codec) parts.push(s.codec);
  if (s.kbps != null) parts.push(s.kbps >= 1000 ? `${(s.kbps / 1000).toFixed(1)} Мбит/с` : `${s.kbps} кбит/с`);
  if (s.route) parts.push(ROUTE_LABEL[s.route] ?? s.route);
  if (s.rttMs != null) parts.push(`задержка сети ${s.rttMs} мс`);
  return parts.join(' · ');
}

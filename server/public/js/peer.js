// Обёртка над RTCPeerConnection по схеме «perfect negotiation»:
// любая сторона может начать пересогласование (новая дорожка, ICE restart), коллизии разрешаются ролью polite.

const DISCONNECT_GRACE_MS = 4000;

export class Peer {
  /**
   * @param {object} o
   * @param {RTCIceServer[]} o.iceServers
   * @param {boolean} o.polite          экран автомобиля уступает при коллизии предложений
   * @param {(data: object) => void} o.send   отправка сигнала другой стороне
   * @param {(state: string) => void} [o.onState]
   * @param {(event: RTCTrackEvent) => void} [o.onTrack]
   * @param {(channel: RTCDataChannel) => void} [o.onChannel]
   * @param {string} [o.preferCodec]    'h264' | 'vp8' | 'vp9' | 'av1' — пожелание для входящего видео
   */
  constructor({ iceServers, polite, send, onState, onTrack, onChannel, preferCodec }) {
    Object.assign(this, { polite, send, onState, preferCodec });
    this.makingOffer = false;
    this.ignoreOffer = false;
    this.closed = false;
    this.chain = Promise.resolve();
    this.disconnectTimer = null;

    const pc = (this.pc = new RTCPeerConnection({ iceServers }));

    pc.onnegotiationneeded = async () => {
      try {
        this.makingOffer = true;
        await pc.setLocalDescription();
        this.sendDescription();
      } catch (error) {
        console.warn('offer failed', error);
      } finally {
        this.makingOffer = false;
      }
    };

    pc.onicecandidate = ({ candidate }) => {
      if (candidate && candidate.candidate) send({ candidate: candidate.toJSON() });
    };

    pc.oniceconnectionstatechange = () => {
      clearTimeout(this.disconnectTimer);
      if (pc.iceConnectionState === 'failed') this.restartIce();
      else if (pc.iceConnectionState === 'disconnected') {
        // Короткие провалы связи браузер чинит сам; если не починил — собираем маршрут заново.
        this.disconnectTimer = setTimeout(() => {
          if (pc.iceConnectionState === 'disconnected') this.restartIce();
        }, DISCONNECT_GRACE_MS);
      }
    };

    pc.onconnectionstatechange = () => onState?.(pc.connectionState);
    pc.ontrack = (event) => onTrack?.(event);
    pc.ondatachannel = (event) => onChannel?.(event.channel);
  }

  get connected() {
    return this.pc.connectionState === 'connected';
  }

  sendDescription() {
    const { type, sdp } = this.pc.localDescription;
    this.send({ description: { type, sdp } });
  }

  /** Сигналы обрабатываются строго по порядку. */
  handle(data) {
    this.chain = this.chain.then(() => this.apply(data)).catch((error) => console.warn('signal failed', error));
    return this.chain;
  }

  async apply({ description, candidate }) {
    const pc = this.pc;
    if (this.closed) return;

    if (description) {
      const collision = description.type === 'offer' && (this.makingOffer || pc.signalingState !== 'stable');
      this.ignoreOffer = !this.polite && collision;
      if (this.ignoreOffer) return;
      await pc.setRemoteDescription(description);
      if (description.type === 'offer') {
        this.applyCodecPreference();
        await pc.setLocalDescription();
        this.sendDescription();
      }
    } else if (candidate) {
      try {
        await pc.addIceCandidate(candidate);
      } catch (error) {
        if (!this.ignoreOffer) throw error;
      }
    }
  }

  /** Ставит желаемый кодек первым в ответе; остальные остаются как запасные. */
  applyCodecPreference() {
    if (!this.preferCodec || !window.RTCRtpReceiver?.getCapabilities) return;
    const wanted = `video/${this.preferCodec}`.toLowerCase();
    const codecs = RTCRtpReceiver.getCapabilities('video')?.codecs ?? [];
    if (!codecs.some((c) => c.mimeType.toLowerCase() === wanted)) return;
    const sorted = [
      ...codecs.filter((c) => c.mimeType.toLowerCase() === wanted),
      ...codecs.filter((c) => c.mimeType.toLowerCase() !== wanted),
    ];
    for (const transceiver of this.pc.getTransceivers()) {
      if (transceiver.receiver.track?.kind !== 'video' || transceiver.stopped) continue;
      try {
        transceiver.setCodecPreferences(sorted);
      } catch (error) {
        console.warn('codec preference rejected', error);
      }
    }
  }

  restartIce() {
    if (this.closed || this.pc.signalingState === 'closed') return;
    try {
      this.pc.restartIce();
    } catch (error) {
      console.warn('restartIce failed', error);
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.disconnectTimer);
    const pc = this.pc;
    pc.onnegotiationneeded = pc.onicecandidate = pc.oniceconnectionstatechange = null;
    pc.onconnectionstatechange = pc.ontrack = pc.ondatachannel = null;
    pc.close();
  }
}

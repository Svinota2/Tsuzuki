/**
 * Convert an authoritative room snapshot to an action for a ready player.
 * Pass serverNowMs from a server-clock estimate, not the raw device clock.
 * Track lastAppliedVersion per room. On reconnect force a fresh snapshot by
 * passing -1. Only advance the version after the player accepts the action.
 */
export function planRoomPlayback(snapshot, player, serverNowMs, lastAppliedVersion = -1) {
  const { version, state, position_ms: positionMs, server_at: serverAt } = snapshot || {};
  const commandMs = Date.parse(serverAt);
  if (!Number.isSafeInteger(version) || version <= lastAppliedVersion ||
      !['playing', 'paused'].includes(state) || !Number.isFinite(positionMs) ||
      positionMs < 0 || !Number.isFinite(commandMs) || !Number.isFinite(serverNowMs) ||
      !Number.isFinite(player.currentTime)) return null;

  const playing = state === 'playing';
  const elapsed = playing ? Math.max(0, serverNowMs - commandMs) : 0;
  const duration = Number.isFinite(player.duration) && player.duration > 0
    ? player.duration : Infinity;
  const targetSeconds = Math.min(duration, (positionMs + elapsed) / 1000);
  const drift = Math.abs(player.currentTime - targetSeconds);

  return {
    version,
    targetSeconds,
    seek: drift > (playing ? 0.75 : 0.15),
    play: playing && targetSeconds < duration,
  };
}
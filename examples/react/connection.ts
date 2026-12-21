/** A changed source or invalid grant needs user review before more personal predictions. */
export function requiresReview(code: string) {
  return ['context_changed_reconnect', 'connection_revoked', 'connection_not_found',
    'invalid_connection', 'response_identity_mismatch'].includes(code);
}

export async function loadConnection(signal?: AbortSignal) {
  const response = await fetch('/api/clone/state', { signal });
  if (!response.ok) throw new Error('Connection unavailable');
  const data = await response.json();
  const id = data.connection_id;
  if (id !== null && (typeof id !== 'string' || !id)) throw new Error('Invalid connection state');
  return { id: id ?? '', faultsEnabled: data.faults_enabled === true, review: data.reconnect_required === true };
}

export type ZkC3ErrorReason =
  | 'invalid_connection'
  | 'blocked_host'
  | 'unauthorized'
  | 'unreachable'
  | 'timeout'
  | 'aborted'
  | 'protocol'
  | 'rejected'
  | 'unsupported_layout'
  | 'unsupported_operation'
  | 'invalid_argument'
  /** Accepted the TCP connection, then closed it unanswered: another client holds it. */
  | 'busy';

/** Never retain native errors, connection details, passwords or controller payloads. */
export class ZkC3Error extends Error {
  constructor(readonly reason: ZkC3ErrorReason) {
    super(`ZK C3 controller request failed (${reason})`);
    this.name = 'ZkC3Error';
  }
}

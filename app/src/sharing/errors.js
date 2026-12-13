export class SharingError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const fail = (status, message) => { throw new SharingError(status, message); };
export const notFound = () => fail(404, 'Not found.');

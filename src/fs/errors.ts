export type FsErrorCode =
  | 'not-found'
  | 'exists'
  | 'not-dir'
  | 'not-file'
  | 'not-text'
  | 'dir-not-empty'
  | 'disk-full'
  | 'no-volume'
  | 'bad-volume'
  | 'invalid-name'
  | 'invalid-path'
  | 'protected'
  | 'in-use'
  | 'cross-device';

const TEXT: Record<FsErrorCode, string> = {
  'not-found': 'Object not found',
  exists: 'Object already exists',
  'not-dir': 'Object is not a directory',
  'not-file': 'Object is not a file',
  'not-text': 'Object is not a text file',
  'dir-not-empty': 'Directory not empty',
  'disk-full': 'Disk full',
  'no-volume': 'Volume not mounted',
  'bad-volume': 'Not a DOS disk',
  'invalid-name': 'Invalid name',
  'invalid-path': 'Invalid path',
  protected: 'Object is protected',
  'in-use': 'Object is in use',
  'cross-device': 'Rename across devices',
};

export class FsError extends Error {
  constructor(
    readonly code: FsErrorCode,
    /** The path or name the error is about. */
    readonly subject = '',
  ) {
    super(subject ? `${subject}: ${TEXT[code]}` : TEXT[code]);
    this.name = 'FsError';
  }
}

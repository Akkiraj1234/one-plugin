export {
    MarkDbError,
    type MarkDbErrorCode,
    type MarkDbErrorOptions

} from '@/core/markdb/errors';

export {
    FileStream,
    type ReadBytesResult,
    type ReadContinuation,
    type StreamPosition

} from '@/core/markdb/filestream';

export {
    normalizeStorageDirectory,
    encodeText,
    decodeText,

} from '@/core/markdb/utils';

export type {
    MarkDbApplicationApi,

} from '@/core/markdb/maindb';
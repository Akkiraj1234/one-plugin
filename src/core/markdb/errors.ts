export type MarkDbErrorCode =
	| 'INVALID_ARGUMENT'
	| 'INVALID_STATE'
	| 'ALREADY_EXISTS'
	| 'NOT_FOUND'
	| 'IO_ERROR'
	| 'CORRUPTED_DATA'
	| 'RECOVERY_FAILED'
	| 'UNSUPPORTED_OPERATION';

/**
 * Provides optional metadata when constructing a {@link MarkDbError}.
 *
 * This interface allows additional context to be associated with an error
 * without changing its primary message or error code.
 *
 * @public
 */
export interface MarkDbErrorOptions {
	cause?: unknown;
}

/**
 * Represents an error originating from a MarkDB operation.
 *
 * MarkDB uses this class to provide a consistent error structure across
 * its internal components, including database management, file streams,
 * storage operations, and transaction handling.
 *
 * Each instance contains:
 * - A human-readable message describing the failure.
 * - A {@link MarkDbErrorCode} identifying the category of the failure.
 * - An optional original error, available through the `cause` property.
 *
 * The error code is intended for programmatic error handling, while the
 * message provides additional context for debugging and logging.
 *
 * Static factory methods are provided for commonly used error categories
 * to keep error creation consistent across the codebase.
 *
 * @public
 */
export class MarkDbError extends Error {
	readonly cause?: unknown;

	/**
	 * Creates a new MarkDB error.
	 *
	 * @param message - A human-readable description of the failure.
	 * @param code - A stable error category used to identify the type of failure.
	 * @param options - Optional metadata containing the original cause of the error.
	 */
	constructor(message: string, readonly code: MarkDbErrorCode, options?: MarkDbErrorOptions) {
		super(message);
		this.name = 'MarkDbError';
		this.cause = options?.cause;
		Object.setPrototypeOf(this, new.target.prototype);
	}

	/**
	 * Creates an error indicating that an operation received invalid input.
	 *
	 * Use this when an argument does not satisfy the requirements of an
	 * operation, such as an invalid stream range, database name, or path.
	 *
	 * @param message - Description of the invalid argument or input.
	 * @returns A MarkDB error with the `INVALID_ARGUMENT` code.
	 */
	static invalidArgument(message: string): MarkDbError {
		return new MarkDbError(message, 'INVALID_ARGUMENT');
	}

	/**
	 * Creates an error indicating that an operation cannot be performed
	 * because the resource is currently in an invalid state.
	 *
	 * Use this when an operation violates the expected lifecycle or state
	 * of a resource, such as attempting to append to a closed WAL instance.
	 *
	 * @param message - Description of the invalid resource state.
	 * @returns A MarkDB error with the `INVALID_STATE` code.
	 */
	static invalidState(message: string): MarkDbError {
		return new MarkDbError(message, 'INVALID_STATE');
	}

	/**
	 * Creates an error indicating that the requested resource already exists.
	 *
	 * Use this when an operation requires a new resource but a resource
	 * with the same identity or location is already present.
	 *
	 * @param message - Description of the existing resource.
	 * @returns A MarkDB error with the `ALREADY_EXISTS` code.
	 */
	static alreadyExists(message: string): MarkDbError {
		return new MarkDbError(message, 'ALREADY_EXISTS');
	}

	/**
	 * Creates an error indicating that the requested resource could not be found.
	 *
	 * Use this when a database, file, directory, or other required resource
	 * does not exist at the expected location.
	 *
	 * @param message - Description of the missing resource.
	 * @returns A MarkDB error with the `NOT_FOUND` code.
	 */
	static notFound(message: string): MarkDbError {
		return new MarkDbError(message, 'NOT_FOUND');
	}

	/**
	 * Creates an error indicating that a storage-related operation failed.
	 *
	 * Use this when an underlying storage adapter or file operation fails,
	 * including reading, writing, appending, or removing persisted data.
	 *
	 * The original error can be provided through `cause` to preserve
	 * diagnostic information from the underlying implementation.
	 *
	 * @param message - Description of the failed storage operation.
	 * @param cause - The original error responsible for the failure, if available.
	 * @returns A MarkDB error with the `IO_ERROR` code.
	 */
	static io(message: string, cause?: unknown): MarkDbError {
		return new MarkDbError(
			message,
			'IO_ERROR',
			cause === undefined ? undefined : { cause }
		);
	}

	/**
	 * Creates an error indicating that persisted data is invalid or corrupted.
	 *
	 * Use this when stored content cannot be parsed, validated, or trusted
	 * because it violates the expected format or structural invariants.
	 *
	 * Examples include malformed WAL records, invalid stream indexes,
	 * and inconsistent chunk metadata.
	 *
	 * @param message - Description of the invalid or corrupted data.
	 * @returns A MarkDB error with the `CORRUPTED_DATA` code.
	 */
	static corruptedData(message: string): MarkDbError {
		return new MarkDbError(message, 'CORRUPTED_DATA');
	}

	/**
	 * Creates an error indicating that recovery of an interrupted operation failed.
	 *
	 * Use this when MarkDB cannot restore a consistent state after an
	 * incomplete transaction or interrupted persistence operation.
	 *
	 * The original error can be provided through `cause` when recovery
	 * fails because of an underlying storage or processing error.
	 *
	 * @param message - Description of the recovery failure.
	 * @param cause - The original error that prevented recovery, if available.
	 * @returns A MarkDB error with the `RECOVERY_FAILED` code.
	 */
	static recoveryFailed(message: string, cause?: unknown): MarkDbError {
		return new MarkDbError(
			message,
			'RECOVERY_FAILED',
			cause === undefined ? undefined : { cause }
		);
	}

	/**
	 * Creates an error indicating that the requested operation is unsupported.
	 * Use this when an operation is not implemented or is not available
	 * for the requested resource or database configuration.
	 *
	 * @param message - Description of the unsupported operation.
	 * @returns A MarkDB error with the `UNSUPPORTED_OPERATION` code.
	 */
	static unsupported(message: string): MarkDbError {
		return new MarkDbError(message, 'UNSUPPORTED_OPERATION');
	}
}
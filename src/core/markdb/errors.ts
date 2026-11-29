export class MarkDbError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'MarkDbError';
	}
}

/** A conversion failure the user can act on: its code picks the message shown in the import tray. */
export class ImportConversionError extends Error {
  constructor(
    readonly code: string,
    message = code,
    readonly retryable = false,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "ImportConversionError";
  }
}

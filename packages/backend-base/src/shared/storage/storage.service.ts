import { BunS3Helper, type MultipartUpload } from "./bun-s3.helper";
import storageConstants from "./storage.constants";

/**
 * Object storage service backed by Bun's built-in S3 client.
 *
 * Per spec feat-integrations br-int-003 (Phase 1 decision D-002): the legacy
 * @aws-sdk/client-s3 implementation has been replaced by `BunS3Helper`. The
 * surface exposed here is the actual surface in use across the codebase
 * (audio.service, audio-cleanup.service, offline.service): putGlobalObject,
 * getGlobalObjectUrl, deleteObject. Bucket-level provisioning is handled by
 * infrastructure (MinIO local, DigitalOcean Spaces production).
 */
export class ObjectStorageService {
  private readonly helper: BunS3Helper;

  constructor() {
    const endpoint = process.env.OBJECT_STORAGE_ENDPOINT;
    const region = process.env.OBJECT_STORAGE_REGION;
    const bucket = process.env.OBJECT_STORAGE_BUCKET;
    const accessKeyId = process.env.OBJECT_STORAGE_ACCESS_KEY_ID;
    const secretAccessKey = process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY;

    if (!endpoint || !region || !bucket || !accessKeyId || !secretAccessKey) {
      console.error(
        `Missing ${ObjectStorageService.name} environment variables`,
      );
    }

    this.helper = new BunS3Helper(
      endpoint ?? "",
      region ?? "",
      bucket ?? "",
      accessKeyId ?? "",
      secretAccessKey ?? "",
    );
  }

  /**
   * Upload an object at an arbitrary key.
   * Used for non-user-scoped assets such as generated audio.
   */
  public async putGlobalObject({
    key,
    body,
    contentType,
  }: {
    key: string;
    body: Buffer;
    contentType: string;
  }): Promise<void> {
    await this.helper.putObject(key, body, contentType);
  }

  /**
   * Upload a stream as a multipart object, returning the bytes written.
   *
   * Use this rather than `putGlobalObject` for anything whose size is not known
   * to be small: that path takes a Buffer, so the whole object sits in memory
   * and a single PUT caps at S3's 5 GB limit. A recorded session can exceed
   * both. Ceiling here: `MAX_STREAMED_OBJECT_BYTES` (~160 GB).
   */
  public async putGlobalObjectStream({
    key,
    body,
    contentType,
  }: {
    key: string;
    body: ReadableStream<Uint8Array>;
    contentType?: string;
  }): Promise<number> {
    return this.helper.putObjectStream(key, body, contentType);
  }

  public async startGlobalMultipart({
    key,
    contentType,
  }: {
    key: string;
    contentType?: string;
  }): Promise<MultipartUpload> {
    return this.helper.startMultipart(key, contentType);
  }

  /** The object as a stream. Null when the key does not exist. */
  public async getGlobalObjectStream(
    key: string,
  ): Promise<ReadableStream<Uint8Array> | null> {
    return this.helper.getObjectStream(key);
  }

  /**
   * A byte range, inclusive at both ends, HTTP `Range` semantics, so a caller
   * serving one does not have to convert. Null when the key does not exist.
   */
  public async getGlobalObjectRange(
    key: string,
    start: number,
    end?: number,
  ): Promise<Uint8Array | null> {
    return this.helper.getObjectRange(key, start, end);
  }

  /**
   * Return a presigned GET URL for an arbitrary key.
   */
  public async getGlobalObjectUrl({
    key,
    expiresInSeconds,
  }: {
    key: string;
    expiresInSeconds?: number;
  }): Promise<string> {
    const ttl =
      expiresInSeconds ??
      storageConstants.publicObjectStorageUrlExpiresInSeconds();
    return this.helper.presignUrl(key, ttl, "GET");
  }

  public async getGlobalObjectUploadUrl({
    key,
    expiresInSeconds,
    contentLength,
    contentType,
  }: {
    key: string;
    expiresInSeconds: number;
    contentLength?: number;
    contentType?: string;
  }): Promise<string> {
    return contentLength === undefined
      ? this.helper.presignUrl(key, expiresInSeconds, "PUT")
      : this.helper.presignPutOfLength(
          key,
          expiresInSeconds,
          contentLength,
          contentType,
        );
  }

  public async listGlobalObjects(prefix: string) {
    return this.helper.listObjects(prefix);
  }

  public async objectSize(key: string): Promise<number | null> {
    return this.helper.size(key);
  }

  public async getGlobalObjectText(key: string): Promise<string | null> {
    return this.helper.getObjectText(key);
  }

  /**
   * Delete an object by key from the default bucket. Returns false if the
   * underlying call throws (callers retry the DB row on the next sweep).
   */
  public async deleteObject(key: string): Promise<boolean> {
    try {
      await this.helper.deleteObject(key);
      return true;
    } catch (error) {
      console.log(error);
      return false;
    }
  }
}

import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const bucketName =
  process.env.AWS_S3_BUCKET_NAME ||
  process.env.AWS_BUCKET_NAME ||
  process.env.S3_BUCKET_NAME ||
  '';

const region =
  process.env.AWS_REGION ||
  process.env.AWS_DEFAULT_REGION ||
  'ap-south-1';

let cachedS3Client: S3Client | null = null;
let cachedS3ConfigKey = '';

function getS3Client(): S3Client | null {
  if (!bucketName) return null;

  const accessKeyId = process.env.AWS_ACCESS_KEY_ID?.trim() || '';
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY?.trim() || '';
  const endpoint = process.env.AWS_S3_ENDPOINT?.trim() || '';
  const configKey = `${bucketName}|${region}|${accessKeyId}|${secretAccessKey}|${endpoint}`;

  if (cachedS3Client && cachedS3ConfigKey === configKey) {
    return cachedS3Client;
  }

  if (accessKeyId && secretAccessKey) {
    cachedS3Client = new S3Client({
      region,
      credentials: {
        accessKeyId,
        secretAccessKey,
      },
      ...(endpoint ? { endpoint } : {}),
    });
  } else {
    // Fallback: Default AWS credential chain (e.g. EC2 IAM Instance Profile / Role)
    cachedS3Client = new S3Client({
      region,
      ...(endpoint ? { endpoint } : {}),
    });
  }

  cachedS3ConfigKey = configKey;
  return cachedS3Client;
}

export function isS3Configured(): boolean {
  return Boolean(bucketName);
}

export function getS3BucketName(): string {
  return bucketName;
}

export function getS3Region(): string {
  return region;
}

function normalizeS3Key(key: string): string {
  const trimmed = key.trim();
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    try {
      const url = new URL(trimmed);
      return decodeURIComponent(url.pathname.replace(/^\/+/, ''));
    } catch {}
  }
  return trimmed.replace(/\\/g, '/').replace(/^\/+/, '');
}

/**
 * Upload any file buffer to AWS S3.
 */
export async function uploadFileToS3(
  key: string,
  buffer: Buffer,
  contentType = 'application/octet-stream'
): Promise<{ success: boolean; key: string; s3Url?: string; error?: string }> {
  const client = getS3Client();
  if (!client || !bucketName) {
    return { success: false, key, error: 'S3 is not configured (missing AWS_S3_BUCKET_NAME)' };
  }

  const cleanKey = normalizeS3Key(key);
  try {
    await client.send(
      new PutObjectCommand({
        Bucket: bucketName,
        Key: cleanKey,
        Body: buffer,
        ContentType: contentType,
        ContentDisposition: 'inline',
      })
    );

    const s3Url = `https://${bucketName}.s3.${region}.amazonaws.com/${cleanKey}`;
    return { success: true, key: cleanKey, s3Url };
  } catch (error: any) {
    const errCode = error?.name || error?.Code || 'S3Error';
    const errMsg = error?.message || String(error);
    console.error(`[S3] Upload failed (${errCode}) for bucket="${bucketName}" key="${cleanKey}": ${errMsg}`);
    return { success: false, key: cleanKey, error: `${errCode}: ${errMsg}` };
  }
}

/**
 * Download any file buffer directly from S3.
 */
export async function getFileBufferFromS3(key: string): Promise<Buffer | null> {
  const client = getS3Client();
  if (!client || !bucketName) return null;

  const cleanKey = normalizeS3Key(key);
  try {
    const response = await client.send(
      new GetObjectCommand({
        Bucket: bucketName,
        Key: cleanKey,
      })
    );
    if (!response.Body) return null;
    const byteArray = await response.Body.transformToByteArray();
    return Buffer.from(byteArray);
  } catch (error: any) {
    const errCode = error?.name || error?.Code || 'S3Error';
    if (errCode !== 'NoSuchKey' && errCode !== 'NotFound') {
      console.warn(`[S3] Download failed (${errCode}) for key="${cleanKey}":`, error?.message || error);
    }
    return null;
  }
}

/**
 * Check if a file exists in S3.
 */
export async function checkFileExistsInS3(key: string): Promise<boolean> {
  const client = getS3Client();
  if (!client || !bucketName) return false;

  const cleanKey = normalizeS3Key(key);
  try {
    await client.send(
      new HeadObjectCommand({
        Bucket: bucketName,
        Key: cleanKey,
      })
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Delete a file from S3.
 */
export async function deleteFileFromS3(key: string): Promise<boolean> {
  const client = getS3Client();
  if (!client || !bucketName) return false;

  const cleanKey = normalizeS3Key(key);
  try {
    await client.send(
      new DeleteObjectCommand({
        Bucket: bucketName,
        Key: cleanKey,
      })
    );
    return true;
  } catch (error: any) {
    console.warn(`[S3] Delete failed for key="${cleanKey}":`, error?.message || error);
    return false;
  }
}

/**
 * Generate a pre-signed download / view URL for a file in S3.
 * Default expiration: 1 hour (3600 seconds).
 */
export async function getFilePresignedUrl(
  key: string,
  expiresInSeconds = 3600
): Promise<string | null> {
  const client = getS3Client();
  if (!client || !bucketName) return null;

  try {
    const cleanKey = key.replace(/\\/g, '/').replace(/^\/+/, '');
    const command = new GetObjectCommand({
      Bucket: bucketName,
      Key: cleanKey,
    });
    return await getSignedUrl(client, command, { expiresIn: expiresInSeconds });
  } catch (error) {
    console.warn('[S3] Failed to generate presigned URL for key:', key, error);
    return null;
  }
}

// ============================================================
// SALARY SLIP S3 ALIASES (Backward compatibility)
// ============================================================

export async function uploadSalarySlipToS3(
  key: string,
  buffer: Buffer,
  contentType = 'application/pdf'
) {
  return uploadFileToS3(key, buffer, contentType);
}

export async function getSalarySlipPresignedUrl(key: string, expiresInSeconds = 3600) {
  return getFilePresignedUrl(key, expiresInSeconds);
}

export async function getSalarySlipBufferFromS3(key: string) {
  return getFileBufferFromS3(key);
}

export async function deleteSalarySlipFromS3(key: string) {
  return deleteFileFromS3(key);
}

// ============================================================
// EMPLOYEE DOCUMENTS S3 ALIASES
// ============================================================

export async function uploadEmployeeDocumentToS3(
  key: string,
  buffer: Buffer,
  contentType: string
) {
  return uploadFileToS3(key, buffer, contentType);
}

export async function getEmployeeDocumentBufferFromS3(key: string) {
  return getFileBufferFromS3(key);
}

export async function deleteEmployeeDocumentFromS3(key: string) {
  return deleteFileFromS3(key);
}

export async function getEmployeeDocumentPresignedUrl(key: string, expiresInSeconds = 3600) {
  return getFilePresignedUrl(key, expiresInSeconds);
}

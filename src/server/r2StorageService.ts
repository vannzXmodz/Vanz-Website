import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { StorageAssetItem, StorageAssetKind } from '../shared/types.ts';
import { sanitizeUploadFilename } from '../shared/uploadUtils.ts';

function getR2Env() {
  const accountId = process.env.R2_ACCOUNT_ID?.trim() || '';
  const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim() || '';
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim() || '';
  const bucketName = process.env.R2_BUCKET_NAME?.trim() || '';
  const endpoint =
    process.env.R2_ENDPOINT?.trim() ||
    (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : '');
  return { accountId, accessKeyId, secretAccessKey, bucketName, endpoint };
}

export function isR2Configured(): boolean {
  const cfg = getR2Env();
  return Boolean(cfg.endpoint && cfg.accessKeyId && cfg.secretAccessKey && cfg.bucketName);
}

export function getR2BucketName(): string | null {
  const cfg = getR2Env();
  return cfg.bucketName || null;
}

let cachedClient: S3Client | null = null;
let cachedEndpoint = '';

function getR2Client(): S3Client {
  const cfg = getR2Env();
  if (!cfg.endpoint || !cfg.accessKeyId || !cfg.secretAccessKey || !cfg.bucketName) {
    throw new Error('Cloudflare R2 credentials are not configured on the server.');
  }
  if (!cachedClient || cachedEndpoint !== cfg.endpoint) {
    cachedClient = new S3Client({
      region: 'auto',
      endpoint: cfg.endpoint,
      credentials: {
        accessKeyId: cfg.accessKeyId,
        secretAccessKey: cfg.secretAccessKey,
      },
    });
    cachedEndpoint = cfg.endpoint;
  }
  return cachedClient;
}

export function buildR2ObjectKey(
  ownerUid: string,
  jobId: string,
  assetKind: StorageAssetKind,
  filename: string,
): string {
  const safeOwner = ownerUid.replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeJob = jobId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeName = sanitizeUploadFilename(filename);
  return `users/${safeOwner}/projects/${safeJob}/${assetKind}/${safeName}`;
}

export async function createPresignedR2PutUrl(input: {
  ownerUid: string;
  jobId: string;
  assetKind: StorageAssetKind;
  filename: string;
  contentType: string;
}): Promise<{ uploadUrl: string; objectKey: string; expiresInSeconds: number }> {
  const cfg = getR2Env();
  const client = getR2Client();
  const objectKey = buildR2ObjectKey(input.ownerUid, input.jobId, input.assetKind, input.filename);
  const cmd = new PutObjectCommand({
    Bucket: cfg.bucketName,
    Key: objectKey,
    ContentType: input.contentType || 'application/octet-stream',
  });
  const expiresInSeconds = 900;
  const uploadUrl = await getSignedUrl(client, cmd, { expiresIn: expiresInSeconds });
  return { uploadUrl, objectKey, expiresInSeconds };
}

export async function doesR2ObjectExist(objectKey: string): Promise<boolean> {
  if (!isR2Configured() || !objectKey) return false;
  try {
    const cfg = getR2Env();
    const client = getR2Client();
    await client.send(
      new HeadObjectCommand({
        Bucket: cfg.bucketName,
        Key: objectKey,
      }),
    );
    return true;
  } catch {
    return false;
  }
}

export async function createPresignedR2GetUrl(input: {
  objectKey: string;
  downloadFilename?: string;
  contentType?: string;
}): Promise<{ downloadUrl: string; expiresInSeconds: number }> {
  const cfg = getR2Env();
  const client = getR2Client();
  const safeName = input.downloadFilename?.replace(/["\r\n]/g, '_');
  const cmd = new GetObjectCommand({
    Bucket: cfg.bucketName,
    Key: input.objectKey,
    ...(safeName
      ? {
          ResponseContentDisposition: `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(safeName)}`,
        }
      : {}),
    ...(input.contentType ? { ResponseContentType: input.contentType } : {}),
  });
  const expiresInSeconds = 900;
  const downloadUrl = await getSignedUrl(client, cmd, { expiresIn: expiresInSeconds });
  return { downloadUrl, expiresInSeconds };
}

export async function uploadFileToR2(input: {
  localPath: string;
  objectKey: string;
  contentType: string;
}): Promise<boolean> {
  if (!isR2Configured()) return false;
  const cfg = getR2Env();
  const client = getR2Client();
  const stat = await fsp.stat(input.localPath);
  const stream = fs.createReadStream(input.localPath);
  await client.send(
    new PutObjectCommand({
      Bucket: cfg.bucketName,
      Key: input.objectKey,
      Body: stream,
      ContentLength: stat.size,
      ContentType: input.contentType,
    }),
  );
  return true;
}

export async function deleteR2ObjectsByPrefix(prefix: string): Promise<void> {
  if (!isR2Configured()) return;
  const cfg = getR2Env();
  const client = getR2Client();
  const listed = await client.send(
    new ListObjectsV2Command({
      Bucket: cfg.bucketName,
      Prefix: prefix,
    }),
  );
  const keys = (listed.Contents || [])
    .map((obj) => obj.Key)
    .filter((k): k is string => Boolean(k));
  if (keys.length === 0) return;

  await client.send(
    new DeleteObjectsCommand({
      Bucket: cfg.bucketName,
      Delete: { Objects: keys.map((Key) => ({ Key })) },
    }),
  );
}

export async function deleteSingleR2Object(objectKey: string): Promise<void> {
  if (!isR2Configured()) return;
  const cfg = getR2Env();
  const client = getR2Client();
  await client.send(
    new DeleteObjectCommand({
      Bucket: cfg.bucketName,
      Key: objectKey,
    }),
  );
}

export function inferAssetKindFromFilename(name: string): StorageAssetKind {
  if (name.startsWith('source.')) return 'source';
  if (name === 'final_khmer_dubbed.mp4') return 'output';
  if (name.endsWith('.ass') || name.endsWith('.srt')) return 'subtitle';
  if (name.startsWith('seg_') && name.endsWith('.wav')) return 'tts_clip';
  if (name.endsWith('.mp3') || name.endsWith('.wav')) return 'audio';
  return 'temp';
}

export async function collectLocalJobStorageAssets(input: {
  jobId: string;
  jobDir: string;
  projectTitle: string;
  ownerUid: string;
  buildSignedUrl?: (assetKind: StorageAssetKind, filename: string) => string | undefined;
}): Promise<StorageAssetItem[]> {
  const items: StorageAssetItem[] = [];
  const entries = await fsp.readdir(input.jobDir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isFile() || entry.name === 'job_state.json' || entry.name.endsWith('.tmp')) continue;
    const fullPath = path.join(input.jobDir, entry.name);
    const stat = await fsp.stat(fullPath).catch(() => null);
    if (!stat) continue;

    const assetKind = inferAssetKindFromFilename(entry.name);
    const objectKey = buildR2ObjectKey(input.ownerUid, input.jobId, assetKind, entry.name);
    items.push({
      id: `${input.jobId}:${entry.name}`,
      jobId: input.jobId,
      projectTitle: input.projectTitle,
      assetKind,
      filename: entry.name,
      objectKey,
      sizeBytes: stat.size,
      provider: isR2Configured() ? 'cloudflare_r2' : 'local_workspace',
      downloadUrl: input.buildSignedUrl?.(assetKind, entry.name),
      updatedAt: stat.mtimeMs,
    });
  }
  return items;
}

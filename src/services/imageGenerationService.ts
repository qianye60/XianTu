/**
 * 生图渠道。NAI 与 GPT 图片是独立类型，不走对话接口。
 * 连接测试只请求模型列表，不会触发生图。
 */
import axios from 'axios';
import type { APIConfig } from '@/stores/apiManagementStore';
import {
  buildGptImageBody,
  buildNaiBody,
  enrichStoryImagePrompt,
  gptImageEditsUrl,
  gptImagesUrl,
  gptModelsUrl,
  imageErrorMessage,
  naiGenerateUrl,
  naiModelsUrl,
  readNaiPayload,
} from '@/services/imagePlaceholders';

export interface GeneratedImage {
  dataUrl: string;
  seed?: number;
}

export interface ImageReference {
  dataUrl: string;
  description: string;
}

export function supportsImageReferences(api: Pick<APIConfig, 'provider' | 'model'>): boolean {
  return api.provider === 'gpt-image' && !/^dall-e/i.test((api.model || '').trim());
}

const NAI_TIMEOUT = 180_000;
const GPT_TIMEOUT = 240_000;

function bearer(apiKey: string) {
  return { Authorization: `Bearer ${apiKey}` };
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  const mime = blob.type && blob.type.startsWith('image/') ? blob.type : 'image/png';
  return `data:${mime};base64,${btoa(binary)}`;
}

function pngDataUrl(base64: string): string {
  const raw = base64.trim().replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '');
  return `data:image/png;base64,${raw}`;
}

async function urlToDataUrl(url: string): Promise<string> {
  if (url.startsWith('data:image/')) return url;
  const response = await axios.get(url, { responseType: 'blob', timeout: 60_000 });
  return blobToDataUrl(response.data as Blob);
}

export async function listImageModels(api: Pick<APIConfig, 'provider' | 'url' | 'apiKey'>): Promise<string[]> {
  const url = api.provider === 'nai' ? naiModelsUrl(api.url) : gptModelsUrl(api.url);
  const response = await axios.get(url, {
    headers: { ...bearer(api.apiKey), Accept: 'application/json' },
    timeout: 20_000,
  });
  const rows = Array.isArray(response.data?.data) ? response.data.data : [];
  return rows.map((row: { id?: string }) => String(row?.id || '').trim()).filter(Boolean);
}

export async function testImageConnection(api: Pick<APIConfig, 'provider' | 'url' | 'apiKey' | 'name'>): Promise<string[]> {
  if (!api.url?.trim() || !api.apiKey?.trim()) throw new Error('请先填写 API 地址和密钥');
  try {
    const models = await listImageModels(api);
    if (!models.length) throw new Error('模型列表为空');
    return models;
  } catch (error) {
    if (axios.isAxiosError(error) && error.response) {
      throw new Error(imageErrorMessage(error.response.data, error.response.status));
    }
    throw error instanceof Error ? error : new Error('连接失败');
  }
}

async function postOnce(url: string, body: unknown, headers: Record<string, string>, timeout: number) {
  return axios.post(url, body, {
    headers: { ...headers, 'Content-Type': 'application/json', Accept: 'application/json' },
    timeout,
    validateStatus: () => true,
  });
}

function decodePayload(data: ArrayBuffer): unknown {
  const text = new TextDecoder().decode(data);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function postNai(url: string, body: unknown, headers: Record<string, string>, timeout: number) {
  return axios.post(url, body, {
    headers: { ...headers, 'Content-Type': 'application/json', Accept: 'application/zip, application/json' },
    timeout,
    responseType: 'arraybuffer',
    validateStatus: () => true,
  });
}

export async function generateNaiImage(api: APIConfig, prompt: string, size: string, idempotencyKey: string): Promise<GeneratedImage> {
  const body = buildNaiBody({
    prompt,
    model: api.model,
    size,
    steps: api.imageSteps,
    scale: api.imageScale,
    negative: api.negativePrompt,
  });
  const url = naiGenerateUrl(api.url);
  const headers = { ...bearer(api.apiKey), 'Idempotency-Key': idempotencyKey };
  let response = await postNai(url, body, headers, NAI_TIMEOUT);
  if (response.status === 429 || response.status === 503) {
    response = await postNai(url, body, headers, NAI_TIMEOUT);
  }
  const payload = response.data as ArrayBuffer;
  if (response.status !== 201 && response.status !== 200) {
    throw new Error(imageErrorMessage(decodePayload(payload), response.status));
  }
  const image = await readNaiPayload(payload);
  if (image?.base64) return { dataUrl: pngDataUrl(image.base64), seed: image.seed };
  if (image?.bytes) {
    const copy = image.bytes.slice();
    const blob = new Blob([copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength)], { type: image.mime });
    return { dataUrl: await blobToDataUrl(blob), seed: image.seed };
  }
  if (image?.url) return { dataUrl: await urlToDataUrl(image.url), seed: image.seed };
  throw new Error('生图接口没有返回图片');
}

async function generateGptImage(api: APIConfig, prompt: string, size: string, references: ImageReference[]): Promise<GeneratedImage> {
  const referencePrompt = references.map((reference, index) => `Reference image ${index + 1}: ${reference.description}`).join('\n');
  const body = buildGptImageBody({ prompt: [referencePrompt, prompt].filter(Boolean).join('\n\n'), model: api.model, size });
  let response;
  if (references.length) {
    const form = new FormData();
    for (const [key, value] of Object.entries(body)) form.append(key, String(value));
    for (const [index, { dataUrl }] of references.entries()) {
      const image = /^data:image\/(png|jpeg|webp);base64,([\s\S]+)$/i.exec(dataUrl);
      if (!image) throw new Error('参考图格式无效');
      const format = image[1].toLowerCase();
      const bytes = Uint8Array.from(atob(image[2]), (character) => character.charCodeAt(0));
      form.append('image[]', new Blob([bytes], { type: `image/${format}` }), `reference-${index + 1}.${format === 'jpeg' ? 'jpg' : format}`);
    }
    response = await axios.post(gptImageEditsUrl(api.url), form, {
      headers: { ...bearer(api.apiKey), Accept: 'application/json' },
      timeout: GPT_TIMEOUT,
      validateStatus: () => true,
    });
  } else {
    response = await postOnce(gptImagesUrl(api.url), body, bearer(api.apiKey), GPT_TIMEOUT);
  }
  if (response.status < 200 || response.status >= 300) {
    throw new Error(imageErrorMessage(response.data, response.status));
  }
  const item = response.data?.data?.[0];
  if (item?.b64_json) return { dataUrl: pngDataUrl(String(item.b64_json)) };
  if (item?.url) return { dataUrl: await urlToDataUrl(String(item.url)) };
  throw new Error('生图接口没有返回图片');
}

export async function generateImage(
  api: APIConfig, prompt: string, size: string, idempotencyKey: string, references: ImageReference[] = [],
): Promise<GeneratedImage> {
  if (api.provider === 'nai') return generateNaiImage(api, prompt, size, idempotencyKey);
  if (api.provider === 'gpt-image') return generateGptImage(api, prompt, size, supportsImageReferences(api) ? references : []);
  throw new Error('当前渠道不是生图类型');
}

export function generateStoryImage(api: APIConfig, prompt: string, size: string, idempotencyKey: string, references: ImageReference[] = []) {
  return generateImage(api, enrichStoryImagePrompt(prompt), size, idempotencyKey, references);
}

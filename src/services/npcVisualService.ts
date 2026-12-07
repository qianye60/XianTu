import { useCharacterStore } from '@/stores/characterStore';
import { useGameStateStore } from '@/stores/gameStateStore';
import { generateImage, supportsImageReferences } from '@/services/imageGenerationService';
import { resolveConfiguredImageApi } from '@/services/storyImageRunner';
import { isReferenceImage, type NpcVisualKind } from '@/services/npcVisualReferences';

const pending = new Set<string>();

async function resizeNpcImage(blob: Blob): Promise<string> {
  const bitmap = await createImageBitmap(blob).catch(() => { throw new Error('无法读取这张图片'); });
  try {
    const ratio = Math.min(1, 1536 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
    canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('当前浏览器无法处理图片');
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/webp', 0.9);
  } finally {
    bitmap.close();
  }
}

export async function setNpcVisual(npcKey: string, kind: NpcVisualKind, source: 'generate' | File | null): Promise<void> {
  const game = useGameStateStore();
  const characters = useCharacterStore();
  const active = characters.rootState.当前激活存档;
  const npc = game.relationships?.[npcKey];
  if (!active || !npc) throw new Error('当前存档中找不到这位人物');
  const jobKey = JSON.stringify([active.角色ID, active.存档槽位, npcKey, kind]);
  if (pending.has(jobKey)) throw new Error('这张形象图正在处理');
  pending.add(jobKey);
  try {
    let dataUrl: string | undefined;
    if (source === 'generate') {
      const api = resolveConfiguredImageApi();
      if (!api) throw new Error('请在 API 设置里选择一个生图渠道');
      const isAvatar = kind === 'avatar';
      const existing = game.npcVisuals[npcKey]?.[isAvatar ? 'fullBody' : 'avatar'];
      const references = supportsImageReferences(api) && isReferenceImage(existing)
        ? [{ dataUrl: existing, description: 'The same person. Match the face, hair, apparent age, and visible costume details.' }]
        : [];
      const prompt = [
        `Design a consistent Chinese xianxia character reference for ${npc.名字 || npcKey}.`,
        [npc.性别, npc.种族, npc.外貌描述 || npc.外貌, npc.仪容?.概述].filter(Boolean).join('，'),
        isAvatar
          ? 'A single front-facing head-and-shoulders portrait. Center the face. Keep hair, eyes and accessories legible.'
          : 'A single front-facing, head-to-toe full-body reference. Show the complete outfit, accessories and shoes. Natural standing pose, arms slightly apart, centered composition.',
        'Render the character fully clothed in a plain studio setting with soft even lighting. Stable appearance, no wounds or temporary effects, no text, labels, watermark, other people, or multiple views.',
      ].filter(Boolean).join('\n');
      const image = await generateImage(api, prompt, isAvatar ? '1024x1024' : '832x1216', crypto.randomUUID(), references);
      dataUrl = await resizeNpcImage(await (await fetch(image.dataUrl)).blob());
    } else if (source) {
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(source.type) || !source.size || source.size > 10 * 1024 * 1024) {
        throw new Error('请选择 10 MB 以内的 JPG、PNG 或 WebP 图片');
      }
      dataUrl = await resizeNpcImage(source);
    }

    if (characters.rootState.当前激活存档 !== active || !game.relationships?.[npcKey]) {
      throw new Error('存档或人物已切换，形象图没有写入');
    }
    const previous = game.npcVisuals[npcKey];
    const updated = { ...previous, [kind]: dataUrl };
    if (updated.avatar || updated.fullBody) game.npcVisuals = { ...game.npcVisuals, [npcKey]: updated };
    else delete game.npcVisuals[npcKey];
    try {
      await characters.saveCurrentGame();
    } catch (error) {
      if (characters.rootState.当前激活存档 === active && game.relationships?.[npcKey]) {
        const current = game.npcVisuals[npcKey];
        if (current?.[kind] === dataUrl) {
          const restored = { ...current, [kind]: previous?.[kind] };
          if (restored.avatar || restored.fullBody) game.npcVisuals = { ...game.npcVisuals, [npcKey]: restored };
          else delete game.npcVisuals[npcKey];
        }
      }
      throw error;
    }
  } finally {
    pending.delete(jobKey);
  }
}

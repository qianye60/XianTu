import { useCharacterStore } from '@/stores/characterStore';
import { useGameStateStore } from '@/stores/gameStateStore';
import { generateImage, supportsImageReferences } from '@/services/imageGenerationService';
import { resolveConfiguredImageApi } from '@/services/storyImageRunner';
import { isReferenceImage, type NpcVisualKind, type PlayerVisuals } from '@/services/npcVisualReferences';
import type { BodyStats, CharacterBaseInfo } from '@/types/game';

const pending = new Set<string>();

async function resizeVisualImage(blob: Blob): Promise<string> {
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

export async function readVisualImageFile(file: File): Promise<string> {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || !file.size || file.size > 10 * 1024 * 1024) {
    throw new Error('请选择 10 MB 以内的 JPG、PNG 或 WebP 图片');
  }
  return resizeVisualImage(file);
}

export async function generateWardrobeImage(name: string): Promise<string> {
  const api = resolveConfiguredImageApi();
  if (!api) throw new Error('请在 API 设置里选择一个生图渠道');
  const prompt = `Create a Chinese xianxia wardrobe reference for the garment “${name}”. Show only the complete garment on a plain background, with readable colors, fabric, cut, embroidery and details. No person, face, lettering or watermark.`;
  const image = await generateImage(api, prompt, '832x1216', crypto.randomUUID());
  return resizeVisualImage(await (await fetch(image.dataUrl)).blob());
}

export function describePlayerAppearance(character: CharacterBaseInfo | null, body: Partial<BodyStats> | null): string {
  const splendor = body?.仪容;
  const labeledDetails = [
    ['肤色', splendor?.肤色 || body?.肤色],
    ['发色', splendor?.发色 || body?.发色],
    ['瞳色', splendor?.瞳色 || body?.瞳色],
  ].flatMap(([label, value]) => typeof value === 'string' && value.trim() ? [`${label}：${value.trim()}`] : []);
  const clothes = Array.isArray(splendor?.衣着) ? splendor.衣着.map((item) => typeof item === 'string' ? item : item?.描述 || item?.名称).filter(Boolean).join('、') : '';
  const details = [character?.外貌描述 || character?.外貌, splendor?.概述, splendor?.眉眼, splendor?.发型, splendor?.面部,
    ...labeledDetails, splendor?.身材体态, splendor?.穿搭 || clothes];
  const appearance = [...new Set(details.filter((value): value is string => typeof value === 'string' && !!value.trim()))].join('。');
  return appearance || character?.描述?.trim() || '';
}

export async function setCharacterVisual(
  npcKey: string | undefined, kind: NpcVisualKind, source: 'generate' | File | null, appearance?: string,
): Promise<void> {
  const game = useGameStateStore();
  const characters = useCharacterStore();
  const active = characters.rootState.当前激活存档;
  const isPlayer = npcKey === undefined;
  const npc = isPlayer ? undefined : game.relationships?.[npcKey];
  const character = isPlayer ? game.character : npc;
  if (!active || !character) throw new Error('当前存档中找不到这位人物');
  const stillActive = () => characters.rootState.当前激活存档 === active
    && (isPlayer ? Boolean(game.character) : Boolean(game.relationships?.[npcKey]));
  const readVisuals = (): PlayerVisuals | undefined => isPlayer ? game.playerVisuals : game.npcVisuals[npcKey];
  const writeVisuals = (updated: PlayerVisuals) => {
    if (isPlayer) game.playerVisuals = updated;
    else if (updated.avatar || updated.fullBody) game.npcVisuals = { ...game.npcVisuals, [npcKey]: updated };
    else delete game.npcVisuals[npcKey];
  };
  const jobKey = JSON.stringify([active.角色ID, active.存档槽位, npcKey, kind]);
  if (pending.has(jobKey)) throw new Error('这张形象图正在处理');
  pending.add(jobKey);
  try {
    let dataUrl: string | undefined;
    const customAppearance = appearance?.trim();
    const defaultAppearance = isPlayer ? describePlayerAppearance(game.character, game.body) : '';
    if (source === 'generate') {
      const api = resolveConfiguredImageApi();
      if (!api) throw new Error('请在 API 设置里选择一个生图渠道');
      const isAvatar = kind === 'avatar';
      const visuals = readVisuals();
      const existing = visuals?.[isAvatar ? 'fullBody' : 'avatar'];
      const appearanceChanged = isPlayer && customAppearance !== undefined && (customAppearance || defaultAppearance) !== (visuals?.appearance || defaultAppearance);
      const references = !appearanceChanged && supportsImageReferences(api) && isReferenceImage(existing)
        ? [{ dataUrl: existing, description: 'The same person. Match the face, hair, apparent age, and visible costume details.' }]
        : [];
      const prompt = [
        `Design a consistent Chinese xianxia character reference for ${character.名字 || npcKey}.`,
        [character.性别, character.种族, isPlayer && (customAppearance || defaultAppearance), npc?.外貌描述 || npc?.外貌, npc?.仪容?.概述].filter(Boolean).join('，'),
        isAvatar
          ? 'A single front-facing head-and-shoulders portrait. Center the face. Keep hair, eyes and accessories legible.'
          : 'A single front-facing, head-to-toe full-body reference. Show the complete outfit, accessories and shoes. Natural standing pose, arms slightly apart, centered composition.',
        'Render the character fully clothed in a plain studio setting with soft even lighting. Stable appearance, no wounds or temporary effects, no text, labels, watermark, other people, or multiple views.',
      ].filter(Boolean).join('\n');
      const image = await generateImage(api, prompt, isAvatar ? '1024x1024' : '832x1216', crypto.randomUUID(), references);
      dataUrl = await resizeVisualImage(await (await fetch(image.dataUrl)).blob());
    } else if (source) {
      dataUrl = await readVisualImageFile(source);
    }

    if (!stillActive()) {
      throw new Error('存档或人物已切换，形象图没有写入');
    }
    const previous = readVisuals();
    const updated = { ...previous, [kind]: dataUrl };
    const saveAppearance = isPlayer && source === 'generate' && customAppearance !== undefined;
    if (saveAppearance) updated.appearance = customAppearance === defaultAppearance ? undefined : customAppearance;
    writeVisuals(updated);
    try {
      await characters.saveCurrentGame();
    } catch (error) {
      if (stillActive()) {
        const current = readVisuals();
        if (current?.[kind] === dataUrl) {
          const restored = { ...current, [kind]: previous?.[kind] };
          if (saveAppearance && current?.appearance === updated.appearance) restored.appearance = previous?.appearance;
          writeVisuals(restored);
        }
      }
      throw error;
    }
  } finally {
    pending.delete(jobKey);
  }
}

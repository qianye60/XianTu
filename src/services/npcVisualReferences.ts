import type { NpcProfile } from '@/types/game';
import type { ImageReference } from '@/services/imageGenerationService';
import type { StoryImageRecord } from '@/services/imagePlaceholders';

export type NpcVisualKind = 'avatar' | 'fullBody';
export type NpcVisuals = Partial<Record<NpcVisualKind, string>>;
export type NpcVisualLibrary = Record<string, NpcVisuals>;
export type PlayerVisuals = NpcVisuals & { appearance?: string };
export type WardrobeItem = { id: string; name: string; dataUrl: string };
export type OutfitReference = { name: string; wearer?: string; id?: string };
export const VISUAL_SAVE_FIELDS = ['图廊', '人物形象', '主角形象', '衣物间'] as const;

export function isReferenceImage(value: unknown): value is string {
  return typeof value === 'string' && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]/i.test(value);
}

export function normalizePlayerVisuals(value: unknown): PlayerVisuals {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const saved = value as PlayerVisuals;
  return {
    ...(isReferenceImage(saved.avatar) ? { avatar: saved.avatar } : {}),
    ...(isReferenceImage(saved.fullBody) ? { fullBody: saved.fullBody } : {}),
    ...(typeof saved.appearance === 'string' && saved.appearance.trim() ? { appearance: saved.appearance.trim() } : {}),
  };
}

export function normalizeWardrobeName(name: string): string {
  return name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

export function normalizeWardrobe(value: unknown): WardrobeItem[] {
  if (!Array.isArray(value)) return [];
  const ids = new Set<string>();
  const names = new Set<string>();
  const valid: WardrobeItem[] = [];
  for (const row of value) {
    if (!row || typeof row.id !== 'string' || !row.id || typeof row.name !== 'string' || !isReferenceImage(row.dataUrl)) continue;
    const key = normalizeWardrobeName(row.name);
    if (!key || ids.has(row.id) || names.has(key)) continue;
    ids.add(row.id);
    names.add(key);
    valid.push({ id: row.id, name: row.name.trim(), dataUrl: row.dataUrl });
  }
  return valid;
}

export function isPlayerReference(name: string | undefined, playerName: string | undefined): boolean {
  if (!name) return false;
  const value = normalizeWardrobeName(name);
  return ['主角', '玩家', '你', 'player', 'protagonist'].includes(value)
    || Boolean(playerName && normalizeWardrobeName(playerName) === value);
}

export function resolveStoryOutfits(outfits: OutfitReference[] | undefined, prompt: string, wardrobe: WardrobeItem[]): OutfitReference[] {
  const normalizedPrompt = normalizeWardrobeName(prompt);
  const named = outfits ?? wardrobe
    .filter((item) => normalizedPrompt.includes(normalizeWardrobeName(item.name)))
    .sort((a, b) => b.name.length - a.name.length)
    .filter((item, index, matching) => !matching.slice(0, index).some((other) => other.name.includes(item.name)))
    .map(({ name }) => ({ name }));
  const linked = new Map<string, OutfitReference>();
  for (const reference of named) {
    const item = wardrobe.find((piece) => normalizeWardrobeName(piece.name) === normalizeWardrobeName(reference.name));
    if (item && !linked.has(item.id)) linked.set(item.id, { ...reference, id: item.id, name: item.name });
  }
  return [...linked.values()];
}

export function normalizeNpcVisuals(value: unknown, relationships: Record<string, NpcProfile> | null): NpcVisualLibrary {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const saved = value as Record<string, NpcVisuals | undefined>;
  const entries: Array<[string, NpcVisuals]> = [];
  for (const key of Object.keys(relationships || {})) {
    const candidate = Object.hasOwn(saved, key) ? saved[key] : undefined;
    const avatar = isReferenceImage(candidate?.avatar) ? candidate.avatar : undefined;
    const fullBody = isReferenceImage(candidate?.fullBody) ? candidate.fullBody : undefined;
    if (avatar || fullBody) entries.push([key, { avatar, fullBody }]);
  }
  return Object.fromEntries(entries);
}

export function inferStoryNpcNames(narrative: string, relationships: Record<string, NpcProfile> | undefined): string[] {
  const names = [...new Set(Object.entries(relationships || {}).map(([key, npc]) => npc?.名字 || key))];
  // 同一个位置先匹配长名；避免把「陆沉舟」同时当成「陆沉」。
  const alternatives = names.filter((name) => name.length >= 2).sort((a, b) => b.length - a.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!alternatives.length) return [];
  const mentions = narrative.match(new RegExp(alternatives.join('|'), 'g')) || [];
  return [...new Set(mentions)].slice(0, 2);
}

export function buildStoryImageReferences(
  image: Pick<StoryImageRecord, 'narrativeIndex' | 'npcNames' | 'includePlayer' | 'outfits'>,
  relationships: Record<string, NpcProfile> | null,
  visuals: NpcVisualLibrary,
  gallery: StoryImageRecord[],
  player?: { name: string; visuals: PlayerVisuals },
  wardrobe: WardrobeItem[] = [],
): ImageReference[] {
  const references: ImageReference[] = [];
  const add = (dataUrl: unknown, description: string) => {
    if (!isReferenceImage(dataUrl)) return;
    const existing = references.find((reference) => reference.dataUrl === dataUrl);
    if (existing) existing.description += ` ${description}`;
    else references.push({ dataUrl, description });
  };
  if (image.includePlayer && player) {
    const figure = player.visuals;
    add(isReferenceImage(figure.fullBody) ? figure.fullBody : figure.avatar,
      `Identity reference for the player character “${player.name}”. Preserve their distinctive face, hair and body; use any matching wardrobe reference for the clothes in this scene.`);
  }
  const npcs = Object.entries(relationships || {});
  for (const name of (image.npcNames || []).slice(0, 2)) {
    const match = npcs.find(([key]) => key === name) || npcs.find(([, npc]) => npc?.名字 === name);
    if (!match) continue;
    const [key, npc] = match;
    const figure = visuals[key];
    const hasFullBody = isReferenceImage(figure?.fullBody);
    add(hasFullBody ? figure?.fullBody : figure?.avatar,
      `Identity reference for NPC “${npc?.名字 || key}” (${hasFullBody ? 'full-body reference' : 'portrait'}). Preserve their distinct face and hair; use any matching wardrobe reference for their clothes in this scene.`);
  }
  // GPT 图片编辑最多接收 16 张参考图，给主角、两位 NPC 和上一回合各留一张。
  for (const outfit of (image.outfits || []).slice(0, 12)) {
    const piece = outfit.id
      ? wardrobe.find((item) => item.id === outfit.id)
      : wardrobe.find((item) => normalizeWardrobeName(item.name) === normalizeWardrobeName(outfit.name));
    const wearer = isPlayerReference(outfit.wearer, player?.name)
      ? `the player character “${player?.name || '主角'}”`
      : outfit.wearer ? `“${outfit.wearer}”` : '';
    add(piece?.dataUrl, `Wardrobe reference for “${outfit.name}”${wearer ? ` worn by ${wearer}` : ' as depicted in the current scene'}. Match its colors, cut, fabric and decorations; use character identity references for faces and bodies.`);
  }
  const previous = gallery.findLast((item) => item.narrativeIndex === image.narrativeIndex - 1
    && item.status === 'done' && isReferenceImage(item.dataUrl));
  add(previous?.dataUrl, 'Previous story scene. Use for continuity of setting, lighting and style. Follow the current prompt for action and composition, the identity references for people, and the wardrobe references for clothes.');
  return references;
}

import type { NpcProfile } from '@/types/game';
import type { ImageReference } from '@/services/imageGenerationService';
import type { StoryImageRecord } from '@/services/imagePlaceholders';

export type NpcVisualKind = 'avatar' | 'fullBody';
export type NpcVisuals = Partial<Record<NpcVisualKind, string>>;
export type NpcVisualLibrary = Record<string, NpcVisuals>;

export function isReferenceImage(value: unknown): value is string {
  return typeof value === 'string' && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]/i.test(value);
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
  image: Pick<StoryImageRecord, 'narrativeIndex' | 'npcNames'>,
  relationships: Record<string, NpcProfile> | null,
  visuals: NpcVisualLibrary,
  gallery: StoryImageRecord[],
): ImageReference[] {
  const references: ImageReference[] = [];
  const add = (dataUrl: unknown, description: string) => {
    if (isReferenceImage(dataUrl) && !references.some((reference) => reference.dataUrl === dataUrl)) {
      references.push({ dataUrl, description });
    }
  };
  const npcs = Object.entries(relationships || {});
  for (const name of (image.npcNames || []).slice(0, 2)) {
    const match = npcs.find(([key]) => key === name) || npcs.find(([, npc]) => npc?.名字 === name);
    if (!match) continue;
    const [key, npc] = match;
    const figure = visuals[key];
    const hasFullBody = isReferenceImage(figure?.fullBody);
    add(hasFullBody ? figure?.fullBody : figure?.avatar,
      `Identity reference for NPC “${npc?.名字 || key}” (${hasFullBody ? 'full-body reference' : 'portrait'}). Preserve this character's distinct face, hair and clothing.`);
  }
  const previous = gallery.findLast((item) => item.narrativeIndex === image.narrativeIndex - 1
    && item.status === 'done' && isReferenceImage(item.dataUrl));
  add(previous?.dataUrl, 'Previous story scene. Use for continuity of setting, lighting and visual style. Follow the current scene prompt for action and composition, and the NPC references for character identity.');
  return references;
}

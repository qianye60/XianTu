<template>
  <label v-if="npcKey === undefined" class="appearance">
    <span class="gm-label">生成用外貌</span>
    <textarea v-model="appearance" class="cc-input" rows="3" :disabled="!!pending" placeholder="填写五官、发型或衣着。留空会读取存档里的外貌资料。" />
  </label>
  <div class="visuals">
    <section v-for="item in slots" :key="item.kind" class="visual">
      <h4 class="gm-label">{{ item.label }}</h4>
      <div class="visual-preview">
        <img v-if="pictures?.[item.kind]" :src="pictures[item.kind]" :alt="`${name}的${item.label}`" />
        <span v-else class="gm-muted">暂无{{ item.label }}</span>
      </div>
      <div class="visual-actions">
        <button type="button" class="cc-btn small" :disabled="!!pending" @click="update(item.kind, 'generate')">
          <Loader2 v-if="pending === item.kind" :size="14" class="cc-spin" />
          <Sparkles v-else :size="14" />
          {{ pending === item.kind ? '处理中' : (pictures?.[item.kind] ? '重新生成' : '生成') }}
        </button>
        <button type="button" class="cc-btn small" :disabled="!!pending" @click="choose(item.kind)">
          <Upload :size="14" />上传
        </button>
        <button v-if="pictures?.[item.kind]" type="button" class="cc-btn small ghost" :disabled="!!pending" @click="remove(item.kind, item.label)">
          移除
        </button>
      </div>
    </section>
    <input ref="picker" type="file" accept="image/jpeg,image/png,image/webp" hidden @change="upload" />
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { Loader2, Sparkles, Upload } from 'lucide-vue-next';
import { useGameStateStore } from '@/stores/gameStateStore';
import { useCharacterStore } from '@/stores/characterStore';
import { describePlayerAppearance, setCharacterVisual } from '@/services/characterVisualService';
import type { NpcVisualKind } from '@/services/npcVisualReferences';
import { confirmDialog } from '@/composables/useDialog';
import { toast } from '@/utils/toast';

const props = defineProps<{ npcKey?: string; name: string }>();
const game = useGameStateStore();
const characters = useCharacterStore();
const pictures = computed(() => props.npcKey === undefined ? game.playerVisuals : game.npcVisuals[props.npcKey]);
const appearanceDraft = ref<string>();
const appearance = computed({
  get: () => appearanceDraft.value ?? game.playerVisuals.appearance ?? describePlayerAppearance(game.character, game.body),
  set: (value: string) => { appearanceDraft.value = value; },
});
watch(() => characters.rootState.当前激活存档, () => { appearanceDraft.value = undefined; });
const slots = [{ kind: 'avatar', label: '头像' }, { kind: 'fullBody', label: '全身像' }] as const;
const picker = ref<HTMLInputElement>();
const pending = ref<NpcVisualKind>();
let uploadTarget: { key?: string; kind: NpcVisualKind; save: typeof characters.rootState.当前激活存档 } | undefined;

async function update(kind: NpcVisualKind, source: 'generate' | File | null, key = props.npcKey) {
  if (pending.value) return;
  pending.value = kind;
  try {
    await setCharacterVisual(key, kind, source, key === undefined ? appearance.value : undefined);
    toast.success(source ? '人物形象已保存' : '人物图片已移除');
  } catch (error) {
    toast.error(error instanceof Error ? error.message : '人物图片处理失败');
  } finally {
    pending.value = undefined;
  }
}

function choose(kind: NpcVisualKind) {
  uploadTarget = { key: props.npcKey, kind, save: characters.rootState.当前激活存档 };
  picker.value?.click();
}

function upload(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  const target = uploadTarget;
  input.value = '';
  uploadTarget = undefined;
  if (file && target && target.save === characters.rootState.当前激活存档) {
    void update(target.kind, file, target.key);
  }
}

async function remove(kind: NpcVisualKind, label: string) {
  const key = props.npcKey;
  const save = characters.rootState.当前激活存档;
  if (await confirmDialog({ title: `移除${label}`, message: `移除「${props.name}」的${label}？`, confirmText: '移除', danger: true })) {
    if (save === characters.rootState.当前激活存档) await update(kind, null, key);
  }
}
</script>

<style scoped>
.appearance {
  display: grid;
  gap: 0.4rem;
  margin-bottom: 0.9rem;
}
.appearance textarea {
  min-width: 0;
  resize: vertical;
}
.visuals {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.75rem;
}
.visual {
  display: grid;
  align-content: start;
  gap: 0.6rem;
}
.visual-preview {
  display: grid;
  place-items: center;
  aspect-ratio: 3 / 4;
  overflow: hidden;
  border: 1px solid var(--cc-border);
  border-radius: 8px;
  background: var(--cc-inset);
}
.visual-preview img {
  min-width: 0;
  min-height: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.visual-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}
</style>

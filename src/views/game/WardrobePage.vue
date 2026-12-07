<template>
  <div class="wardrobe-page">
    <form class="wardrobe-editor" @submit.prevent="save(false)">
      <label class="wardrobe-field">
        <span class="gm-label">衣物名称</span>
        <input v-model="name" class="cc-input" placeholder="例如 玄云道袍" :disabled="busy" required />
      </label>
      <div v-if="picture" class="editor-preview">
        <img :src="picture" :alt="name || '衣物预览'" />
      </div>
      <input ref="picker" type="file" accept="image/jpeg,image/png,image/webp" hidden @change="upload" />
      <div class="wardrobe-actions">
        <button type="button" class="cc-btn small" :disabled="busy" @click="choose">
          <Upload :size="15" />{{ picture ? '更换图片' : '上传图片' }}
        </button>
        <button type="button" class="cc-btn small" :disabled="busy || !name.trim()" @click="save(true)">
          <Sparkles :size="15" />按衣名生成并保存
        </button>
        <button type="submit" class="cc-btn small" :disabled="busy || !name.trim() || !picture">保存衣物</button>
        <button v-if="editingId" type="button" class="cc-btn small ghost" :disabled="busy" @click="reset">取消编辑</button>
      </div>
      <p v-if="busy" class="gm-muted" role="status">正在处理衣物图片…</p>
    </form>

    <EmptyState v-if="!game.wardrobe.length" glyph="衣" title="衣物间还是空的" desc="给衣物命名并配图，剧情画面用到它时就会附上参考图。" compact />
    <ul v-else class="wardrobe-grid">
      <li v-for="item in game.wardrobe" :key="item.id" class="wardrobe-card" :class="{ editing: item.id === editingId }">
        <img :src="item.dataUrl" :alt="item.name" loading="lazy" />
        <h3>{{ item.name }}</h3>
        <div class="wardrobe-actions">
          <button type="button" class="cc-btn small" :disabled="busy" @click="edit(item)">编辑</button>
          <button type="button" class="cc-btn small danger" :disabled="busy" @click="remove(item)">移除</button>
        </div>
      </li>
    </ul>
  </div>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';
import { Sparkles, Upload } from 'lucide-vue-next';
import EmptyState from '@/components/game/EmptyState.vue';
import { confirmDialog } from '@/composables/useDialog';
import { normalizeWardrobeName, type WardrobeItem } from '@/services/npcVisualReferences';
import { generateWardrobeImage, readVisualImageFile } from '@/services/characterVisualService';
import { useCharacterStore } from '@/stores/characterStore';
import { useGameStateStore } from '@/stores/gameStateStore';
import { toast } from '@/utils/toast';

defineOptions({ name: 'WardrobePage' });

const characters = useCharacterStore();
const game = useGameStateStore();
const name = ref('');
const picture = ref('');
const editingId = ref('');
const busy = ref(false);
const picker = ref<HTMLInputElement>();
type ActiveSave = typeof characters.rootState.当前激活存档;
let pickerSave: ActiveSave;
const activeSave = () => characters.rootState.当前激活存档;

function reset() {
  name.value = '';
  picture.value = '';
  editingId.value = '';
}

watch(activeSave, reset);

function edit(item: WardrobeItem) {
  editingId.value = item.id;
  name.value = item.name;
  picture.value = item.dataUrl;
}

async function run(work: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  try {
    await work();
  } catch (error) {
    toast.error(error instanceof Error ? error.message : '衣物图片处理失败');
  } finally {
    busy.value = false;
  }
}

function choose() {
  pickerSave = activeSave();
  picker.value?.click();
}

function upload(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  const save = pickerSave;
  input.value = '';
  if (file && save && save === activeSave()) {
    void run(async () => {
      const dataUrl = await readVisualImageFile(file);
      if (save === activeSave()) picture.value = dataUrl;
    });
  }
}

async function persist(next: WardrobeItem[], save: NonNullable<ActiveSave>) {
  const previous = game.wardrobe;
  game.wardrobe = next;
  try {
    await characters.saveCurrentGame();
  } catch (error) {
    if (save === activeSave()) game.wardrobe = previous;
    throw error;
  }
}

function validateName(value: string, id: string) {
  const key = normalizeWardrobeName(value);
  if (!key) throw new Error('请填写衣物名称');
  if (game.wardrobe.some((item) => item.id !== id && normalizeWardrobeName(item.name) === key)) {
    throw new Error('衣物间已有同名衣物，请使用不同的名字');
  }
}

function save(generate: boolean) {
  const save = activeSave();
  if (!save) return;
  const id = editingId.value || crypto.randomUUID();
  const itemName = name.value.trim();
  return run(async () => {
    validateName(itemName, id);
    const dataUrl = generate ? await generateWardrobeImage(itemName) : picture.value;
    if (!dataUrl || save !== activeSave()) return;
    validateName(itemName, id);
    const item = { id, name: itemName, dataUrl };
    const exists = game.wardrobe.some((current) => current.id === id);
    const next = exists ? game.wardrobe.map((current) => current.id === id ? item : current) : [...game.wardrobe, item];
    await persist(next, save);
    if (save === activeSave()) {
      reset();
      toast.success('衣物已保存');
    }
  });
}

async function remove(item: WardrobeItem) {
  const save = activeSave();
  if (!save) return;
  const confirmed = await confirmDialog({ title: '移除衣物', message: `从衣物间移除「${item.name}」？`, confirmText: '移除', danger: true });
  if (!confirmed || save !== activeSave()) return;
  await run(async () => {
    await persist(game.wardrobe.filter((current) => current.id !== item.id), save);
    if (save === activeSave() && editingId.value === item.id) reset();
  });
}
</script>

<style scoped>
.wardrobe-page {
  display: grid;
  align-content: start;
  gap: 1.1rem;
  min-height: 0;
  padding: 1rem;
  overflow: auto;
}
.wardrobe-editor,
.wardrobe-card {
  display: grid;
  gap: 0.65rem;
  padding: 0.85rem;
  border: 1px solid var(--cc-border);
  border-radius: 8px;
  background: var(--gm-block);
}
.wardrobe-field {
  display: grid;
  gap: 0.45rem;
  max-width: 28rem;
}
.wardrobe-field input {
  min-width: 0;
}
.wardrobe-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}
.wardrobe-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 168px), 1fr));
  gap: 0.75rem;
  margin: 0;
  padding: 0;
  list-style: none;
}
.wardrobe-card.editing {
  border-color: var(--cc-gold);
}
.wardrobe-card h3 {
  margin: 0;
  font-size: 1rem;
  overflow-wrap: anywhere;
}
.wardrobe-card img,
.editor-preview img {
  display: block;
  width: 100%;
  aspect-ratio: 3 / 4;
  object-fit: contain;
  border-radius: 5px;
  background: var(--cc-inset);
}
.editor-preview {
  width: 7rem;
}
</style>

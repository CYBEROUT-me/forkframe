/** Saved projects. The server offers them only in the cloud edition. */
import { validate } from '../graph/model';
import type { Graph } from '../graph/types';
import { workspace } from '../shared/api';
import { PATHS, SITE } from '../shared/site';
import { refresh, say, serialize, useEditor } from './store';

const get = useEditor.getState;
const set = useEditor.setState;

export const projectChanged = () => get().baseline !== serialize();

export function syncText(): string {
  const s = get();
  if (s.starter) return 'Template preview';
  if (!s.projectId || !s.version) return '';
  return s.saving ? 'Saving…' : projectChanged() ? 'Unsaved' : 'Saved · v' + s.version;
}

export async function saveProject() {
  const s = get();
  if (s.saving) throw Error('Save in progress.');
  const encoded = serialize();
  if (s.baseline === encoded) return;
  set({ saving: true });
  try {
    const d = await workspace<{ version: number }>('save', { id: s.projectId, version: s.version, graph: JSON.parse(encoded) });
    set({ version: d.version, baseline: encoded });
  } finally {
    set({ saving: false });
  }
}

/** Save project: create one from the guest editor, or save a new version. */
export async function saveOrCreate() {
  const s = get();
  try {
    if (s.projectId) {
      await saveProject();
      say('Project saved');
      return;
    }
    const p = await workspace<{ id: string }>('create', { graph: s.graph });
    location.href = SITE ? PATHS.editor + '#project=' + p.id : '/project/' + p.id;
    if (SITE) location.reload();
  } catch (e) {
    say((e as Error).message + ' · Save JSON keeps a local copy.');
  }
}

export async function openProject(): Promise<string | null> {
  const s = get();
  try {
    const d = await workspace<{ graph: Graph; version: number }>('get', { id: s.projectId });
    const graph = validate(d.graph);
    set({ graph, version: d.version, baseline: JSON.stringify(graph), guideVisible: d.version === 1, selected: -1 });
    refresh(true);
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}

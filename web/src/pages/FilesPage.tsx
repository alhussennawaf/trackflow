import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthProvider';
import { Files } from '../components/Files';
import { Empty, Loading, Page, useToast } from '../components/ui';
import { createFolder, deleteFolder, renameFolder, useFiles, useProjectFolders, useRefData } from '../lib/api';
import { errorText } from '../lib/supabase';

// Every project starts with these; staff add subfolders (and more top-level folders) as they need them.
const DEFAULT_FOLDERS = ['Drawings', 'Specifications', 'Contracts', 'Correspondence', 'Photos', 'Other'];
const BAD_NAME = /["*:<>?/\\|#%]/;

type Node = { path: string; name: string; children: Node[] };

const parentOf = (path: string) => path.split('/').slice(0, -1).join('/');
const inside = (path: string, folder: string) => path === folder || path.startsWith(folder + '/');

// Builds the folder tree from every known path, adding the folders above each one.
function buildTree(paths: string[]): Node[] {
  const all = new Set<string>();
  for (const p of paths) {
    const parts = p.split('/');
    for (let i = 1; i <= parts.length; i++) all.add(parts.slice(0, i).join('/'));
  }
  const byName = (a: Node, b: Node) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  const nodes = new Map<string, Node>();
  for (const p of all) nodes.set(p, { path: p, name: p.split('/').pop()!, children: [] });
  const roots: Node[] = [];
  for (const n of nodes.values()) (parentOf(n.path) ? nodes.get(parentOf(n.path))!.children : roots).push(n);
  for (const n of nodes.values()) n.children.sort(byName);
  const rank = (n: Node) => { const i = DEFAULT_FOLDERS.indexOf(n.path); return i < 0 ? DEFAULT_FOLDERS.length : i; };
  return roots.sort((a, b) => rank(a) - rank(b) || byName(a, b));
}

// Shared project folders: drawings, specifications and other documents JAK chooses to share.
export function FilesPage() {
  const { isInternal, isManager } = useAuth();
  const ref = useRefData();
  const qc = useQueryClient();
  const toast = useToast();
  const [projectId, setProjectId] = useState('');
  const [folder, setFolder] = useState('Drawings');
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [adding, setAdding] = useState<string | null>(null); // parent path of the folder being added ('' = top level)
  const [name, setName] = useState('');
  const [renaming, setRenaming] = useState(false);
  const [newName, setNewName] = useState('');
  const pid = projectId || ref.data?.projects[0]?.id || '';
  const files = useFiles({ projectId: pid });
  const made = useProjectFolders(pid, isInternal);
  if (ref.isLoading) return <Loading />;
  if (!ref.data?.projects.length) return <Page title="Content / Files"><Empty title="No projects yet" /></Page>;

  const fileList = files.data ?? [];
  const tree = buildTree([...DEFAULT_FOLDERS, ...(made.data ?? []).map((f) => f.path), ...fileList.map((f) => f.folder).filter(Boolean)]);
  const count = (path: string) => fileList.filter((f) => inside(f.folder, path)).length;
  const find = (nodes: Node[], path: string): Node | undefined => {
    for (const n of nodes) { if (n.path === path) return n; const c = find(n.children, path); if (c) return c; }
  };
  const current = find(tree, folder) ?? tree[0];

  const toggle = (path: string) => setOpen((s) => { const n = new Set(s); if (n.has(path)) n.delete(path); else n.add(path); return n; });
  const select = (path: string) => {
    setFolder(path);
    setRenaming(false);
    // show the folder and everything above it
    setOpen((s) => { const n = new Set(s); path.split('/').forEach((_, i, a) => n.add(a.slice(0, i + 1).join('/'))); return n; });
  };
  const switchProject = (id: string) => { setProjectId(id); setFolder('Drawings'); setOpen(new Set()); setAdding(null); setRenaming(false); };

  const startAdding = (parent: string) => { setAdding(parent); setName(''); };
  const add = async (e: FormEvent) => {
    e.preventDefault();
    const n = name.trim().replace(/\s+/g, ' ');
    if (!n || adding === null) return;
    if (BAD_NAME.test(n)) { toast('A folder name cannot contain " * : < > ? / \\ | # %', 'bad'); return; }
    const path = adding ? `${adding}/${n}` : n;
    if (find(tree, path)) { toast('That folder already exists', 'bad'); return; }
    try {
      await createFolder({ project_id: pid, path });
      await qc.invalidateQueries({ queryKey: ['project-folders', pid] });
      setAdding(null);
      select(path);
    } catch (err) { toast(errorText(err), 'bad'); }
  };

  const canRename = isManager && !DEFAULT_FOLDERS.includes(current.path);
  const rename = async (e: FormEvent) => {
    e.preventDefault();
    const n = newName.trim().replace(/\s+/g, ' ');
    if (!n || n === current.name) { setRenaming(false); return; }
    if (BAD_NAME.test(n)) { toast('A folder name cannot contain " * : < > ? / \\ | # %', 'bad'); return; }
    const parent = parentOf(current.path);
    const to = parent ? `${parent}/${n}` : n;
    try {
      const warning = await renameFolder({ project_id: pid, from: current.path, to });
      await Promise.all([qc.invalidateQueries({ queryKey: ['project-folders', pid] }), qc.invalidateQueries({ queryKey: ['files'] })]);
      setRenaming(false);
      select(to);
      toast(warning ?? 'Folder renamed', warning ? 'bad' : undefined);
    } catch (err) { toast(errorText(err), 'bad'); }
  };

  // every folder, for the Move picker
  const allFolders: { value: string; label: string }[] = [];
  const walk = (ns: Node[]) => ns.forEach((n) => { allFolders.push({ value: n.path, label: n.path.split('/').join(' › ') }); walk(n.children); });
  walk(tree);

  const madeHere = made.data?.find((f) => f.path === current.path);
  const canRemove = isManager && !!madeHere && current.children.length === 0 && count(current.path) === 0;
  const remove = async () => {
    if (!madeHere || !window.confirm(`Delete the empty folder "${current.name}"?`)) return;
    try {
      await deleteFolder(madeHere.id);
      await qc.invalidateQueries({ queryKey: ['project-folders', pid] });
      select(parentOf(current.path) || 'Drawings');
    } catch (err) { toast(errorText(err), 'bad'); }
  };

  const newFolderForm = (
    <form className="folder-new" onSubmit={add}>
      <input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={100}
        placeholder={adding ? `New folder in ${adding.split('/').pop()}` : 'New top-level folder'} aria-label="Folder name" />
      <button className="btn primary" disabled={!name.trim()}>Create</button>
      <button type="button" className="btn ghost" onClick={() => setAdding(null)}>Cancel</button>
    </form>
  );

  const renderNode = (n: Node, depth: number) => {
    const isOpen = open.has(n.path);
    return (
      <li key={n.path}>
        <div className={`folder-row${n.path === current.path ? ' on' : ''}`} style={{ paddingLeft: 4 + depth * 14 }}>
          {n.children.length > 0
            ? <button className="folder-toggle" aria-label={isOpen ? `Close ${n.name}` : `Open ${n.name}`} aria-expanded={isOpen} onClick={() => toggle(n.path)}>{isOpen ? '▾' : '▸'}</button>
            : <span className="folder-toggle" />}
          <button className="folder-name" onClick={() => select(n.path)} title={n.path}>
            <span>{n.name}</span><small>{count(n.path)}</small>
          </button>
        </div>
        {isOpen && n.children.length > 0 && <ul>{n.children.map((c) => renderNode(c, depth + 1))}</ul>}
      </li>
    );
  };

  return (
    <Page title={isInternal ? 'Content / Files' : 'Files'}
      subtitle={isInternal ? 'Project folders. Choose who outside JAK can see each file when you upload it.' : 'Drawings and documents JAK has shared with your company.'}>
      <div className="filters">
        <select id="files-project" value={pid} onChange={(e) => switchProject(e.target.value)} aria-label="Project">
          {ref.data.projects.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}
        </select>
      </div>
      <div className="folders">
        <nav className="folder-tree" aria-label="Folders">
          <ul>{tree.map((n) => renderNode(n, 0))}</ul>
          {isInternal && (adding === '' ? newFolderForm
            : <button className="btn ghost folder-add" onClick={() => startAdding('')}>+ New folder</button>)}
        </nav>
        <section className="card folder-body">
          <div className="folder-head">
            <h2 className="folder-path">
              {current.path.split('/').map((part, i, a) => {
                const p = a.slice(0, i + 1).join('/');
                return <span key={p}>{i > 0 && <span className="muted"> › </span>}
                  {i < a.length - 1 ? <button className="link" onClick={() => select(p)}>{part}</button> : part}</span>;
              })}
            </h2>
            <div className="row gap wrap">
              {isInternal && adding !== current.path && <button className="btn" onClick={() => startAdding(current.path)}>+ New subfolder</button>}
              {canRename && !renaming && <button className="btn ghost" onClick={() => { setRenaming(true); setNewName(current.name); }}>Rename</button>}
              {canRemove && <button className="btn ghost danger" onClick={remove}>Delete folder</button>}
            </div>
          </div>
          {renaming && (
            <form className="folder-new" onSubmit={rename}>
              <input autoFocus value={newName} onChange={(e) => setNewName(e.target.value)} maxLength={100} aria-label="New folder name" />
              <button className="btn primary" disabled={!newName.trim()}>Rename</button>
              <button type="button" className="btn ghost" onClick={() => setRenaming(false)}>Cancel</button>
            </form>
          )}
          {isInternal && adding === current.path && newFolderForm}
          {current.children.length > 0 && (
            <ul className="subfolders">
              {current.children.map((c) => (
                <li key={c.path}><button onClick={() => select(c.path)}><span aria-hidden>📁</span> {c.name} <small className="muted">{count(c.path)}</small></button></li>
              ))}
            </ul>
          )}
          <Files key={`${pid}-${current.path}`} owner={{ project_id: pid }} folder={current.path} canUpload={isInternal} canDelete={isManager}
            moveTo={isInternal ? allFolders : undefined}
            empty={current.children.length ? 'No files directly in this folder.' : isInternal ? 'No files in this folder yet.' : 'Nothing has been shared with your company in this folder.'} />
        </section>
      </div>
    </Page>
  );
}

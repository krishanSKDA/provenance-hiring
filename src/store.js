// Tiny JSON-file store. Good enough for a hackathon demo; swap for a DB in production.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEMO } from './demo.js';

const DATA_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
const FILE = path.join(DATA_DIR, DEMO ? 'demo-db.json' : 'db.json'); // demo runs never mix with real candidates

let db = { verifications: {} };
try {
  db = JSON.parse(fs.readFileSync(FILE, 'utf8'));
} catch {
  /* first run: start empty */
}

function save() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(db, null, 2));
}

export const store = {
  list() {
    return Object.values(db.verifications).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },
  get(id) {
    return db.verifications[id] ?? null;
  },
  put(v) {
    db.verifications[v.id] = v;
    save();
    return v;
  },
  update(id, patch) {
    const current = db.verifications[id];
    if (!current) return null;
    const next = { ...current, ...patch, updatedAt: new Date().toISOString() };
    db.verifications[id] = next;
    save();
    return next;
  },
  clear() {
    const n = Object.keys(db.verifications).length;
    db = { verifications: {} };
    save();
    return n;
  },
  remove(id) {
    const existed = Boolean(db.verifications[id]);
    delete db.verifications[id];
    save();
    return existed;
  },
};

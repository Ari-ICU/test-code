import { ConflictException } from '@nestjs/common';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

// File presence selects the store. An incomplete import never switches a
// workspace away from JSON. Runtime reads use the same snapshot
// validation as the JSON store, including the immutable source hash.
export class ProjectSqlite {
  private constructor(private db: DatabaseSync) {}

  static filename(dir: string) {
    const file = path.join(dir,'projects.sqlite');
    for (const p of [path.dirname(dir), dir, file, file+'-wal', file+'-shm', file+'-journal'])
      if (fs.lstatSync(p,{throwIfNoEntry:false})?.isSymbolicLink())
        throw new ConflictException('Unsafe project storage path');
    return file;
  }

  static open(dir: string) {
    const file = this.filename(dir);
    if (!fs.existsSync(file)) return undefined;
    const {DatabaseSync} = require('node:sqlite');
    const db = new DatabaseSync(file);
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;');
    db.prepare('SELECT id, revision, current, backup FROM projects LIMIT 0').all();
    return new ProjectSqlite(db);
  }

  static migrate(dir: string, rows: Iterable<{id:string; revision:number; current:string; backup:string}>) {
    const file = this.filename(dir);
    if (fs.existsSync(file)) throw new ConflictException('SQLite projects already exist');
    fs.mkdirSync(dir,{recursive:true,mode:0o700});
    const temp = file+'.'+randomUUID()+'.tmp';
    const {DatabaseSync} = require('node:sqlite');
    fs.closeSync(fs.openSync(temp,'wx',0o600));
    let count = 0;
    try {
      const db = new DatabaseSync(temp);
      try {
        db.exec('BEGIN IMMEDIATE; CREATE TABLE projects (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, current TEXT NOT NULL, backup TEXT NOT NULL) STRICT');
        const insert = db.prepare('INSERT INTO projects VALUES (?, ?, ?, ?)');
        for (const row of rows) {
          insert.run(row.id,row.revision,row.current,row.backup);
          count++;
        }
        db.exec('COMMIT');
        if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok')
          throw new Error('Project migration failed integrity check');
      } finally { db.close(); }
      fs.linkSync(temp,file);
      return count;
    } finally { fs.unlinkSync(temp); }
  }

  ids() {
    return this.db.prepare('SELECT id FROM projects ORDER BY id').all().map(r=>String(r.id));
  }

  read(id:string, backup:boolean) {
    const row = this.db.prepare(backup ? 'SELECT backup AS data FROM projects WHERE id=?'
      : 'SELECT current AS data FROM projects WHERE id=?').get(id);
    return row ? String(row.data) : undefined;
  }

  write(id:string, revision:number, payload:string) {
    if (revision === 1) {
      this.db.prepare('INSERT INTO projects VALUES (?, ?, ?, ?)').run(id,revision,payload,payload);
      return;
    }
    const update = this.db.prepare('UPDATE projects SET backup=current, current=?, revision=? WHERE id=? AND revision=?');
    if (!update.run(payload,revision,id,revision-1).changes)
      throw new ConflictException('Project changed. Reload before editing.');
  }

  close() { this.db.close(); }
}

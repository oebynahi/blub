import { RequestProblem } from "./request-limits";
type PhotoKind = "post" | "avatar" | "highlight";

export function reviewer(env: Cloudflare.Env, id: string) {
  return !!id && (env.BLUB_REVIEWER_IDS ?? "").split(",").some(entry => entry.trim() === id);
}

export async function queuePhoto(env: Cloudflare.Env, owner: string, kind: PhotoKind, slot: string | null,
  caption: string, bytes: Uint8Array<ArrayBuffer>, mime: string, profile?: D1PreparedStatement) {
  const db=env.DB!, id=crypto.randomUUID();
  const object=(kind==="post" ? "photos/"+owner : kind==="avatar" ? "avatars" : "highlights")+"/"+id;
  const statements=profile ? [profile] : [];
  if(slot!==null)statements.push(
    db.prepare("INSERT OR IGNORE INTO media_cleanup SELECT object FROM review_photos WHERE owner=? AND slot=?").bind(owner,slot),
    db.prepare("DELETE FROM review_photos WHERE owner=? AND slot=?").bind(owner,slot));
  statements.push(db.prepare("INSERT INTO review_photos(id,owner,kind,slot,caption,object,created) VALUES(?,?,?,?,?,?,?)")
    .bind(id,owner,kind,slot,caption,object,Date.now()));
  await env.BUCKET!.put(object,bytes,{httpMetadata:{contentType:mime}});
  try { await db.batch(statements); }
  catch(error){ await env.BUCKET!.delete(object); throw error; }
}

export async function decidePhoto(db: D1Database, id: string, approve: boolean) {
  // All statements select the still-pending row inside one transaction. A second
  // reviewer or a newer replacement cannot publish or delete the winner's bytes.
  const statements = approve ? [
    db.prepare("INSERT INTO posts(id,author,caption,photo,created_at) SELECT id,owner,caption,object,created FROM review_photos WHERE id=? AND kind='post'"),
    db.prepare("UPDATE users SET avatar=?1 WHERE id=(SELECT owner FROM review_photos WHERE id=?1 AND kind='avatar')"),
    db.prepare(`INSERT INTO highlights(id,author,slot) SELECT id,owner,slot FROM review_photos WHERE id=? AND kind='highlight'
      ON CONFLICT(author,slot) DO UPDATE SET id=excluded.id`),
  ] : [db.prepare("INSERT OR IGNORE INTO media_cleanup SELECT object FROM review_photos WHERE id=?")];
  statements.push(db.prepare("DELETE FROM review_photos WHERE id=?"));
  const results=await db.batch(statements.map(stmt=>stmt.bind(id)));
  if(!results.at(-1)?.meta.changes)throw new RequestProblem(404,"This photo is no longer pending.");
}

export async function cleanRemovedMedia(env: Cloudflare.Env) {
  const db=env.DB!, bucket=env.BUCKET!;
  const rows=await db.prepare("SELECT object FROM media_cleanup LIMIT 50").all<{object:string}>();
  if(!rows.results.length)return;
  await bucket.delete(rows.results.map(row=>row.object));
  await db.batch(rows.results.map(row=>db.prepare("DELETE FROM media_cleanup WHERE object=?").bind(row.object)));
}

export async function deleteProfile(db:D1Database, id:string) {
  const statements=[
    "INSERT OR IGNORE INTO media_cleanup SELECT object FROM review_photos WHERE owner=?1",
    "DELETE FROM reports WHERE reporter=?1 OR member=?1",
    "DELETE FROM request_limits WHERE owner=?1",
    "DELETE FROM friendships WHERE sender=?1 OR recipient=?1",
    "DELETE FROM comments WHERE author=?1",
    "DELETE FROM likes WHERE author=?1",
    "DELETE FROM posts WHERE author=?1",
    "DELETE FROM notification_devices WHERE owner=?1",
    "DELETE FROM digest_settings WHERE owner=?1",
    "DELETE FROM users WHERE id=?1",
  ];
  await db.batch(statements.map(sql=>db.prepare(sql).bind(id)));
}

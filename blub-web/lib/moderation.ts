export function reviewer(env: Cloudflare.Env, id: string) {
  return !!id && (env.BLUB_REVIEWER_IDS ?? "").split(",").some(entry => entry.trim() === id);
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

import { env } from "cloudflare:workers";
import { getChatGPTUser } from "../../chatgpt-auth";
import { eventWrites, inbox, setDigest } from "../../../lib/activity";
import { reviewer, queuePhoto, decidePhoto, deleteProfile } from "../../../lib/moderation";
import { cleanPhoto } from "../../../lib/photo";
import { limitedBody, RequestProblem, checkHourlyLimit } from "../../../lib/request-limits";
export const dynamic="force-dynamic";
const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store"}});
const db=()=>env.DB!;
const prompts = [
 {id:"risk",prompt:"What's the biggest risk you've taken?"},
 {id:"proud",prompt:"What's something you're really proud of?"},
 {id:"self",prompt:"Tell us about yourself in one photo."},
];
async function profile(){const u=await getChatGPTUser();return {u,me:u?await db().prepare("SELECT * FROM users WHERE id=?").bind(u.userId).first():null};}
// A block in either direction hides a member's profile and shared-thread activity.
const muted="WITH muted(id) AS (SELECT target FROM member_blocks WHERE owner=? UNION SELECT owner FROM member_blocks WHERE target=?) ";
const visible=`(p.author=? OR p.author IN (SELECT CASE WHEN sender=? THEN recipient ELSE sender END FROM friendships WHERE (sender=? OR recipient=?) AND status='accepted'))`;
export async function GET(req:Request){try{
 const {u,me}=await profile();if(!u)return json({authenticated:false});
 const url=new URL(req.url);const action=url.searchParams.get("action");
 if(action==="review" || action==="reviewPhoto" || action==="reportedPhoto"){
   if(!reviewer(env,u.userId))return json({error:"Unavailable"},403);
   if(action==="review"){
     const photos=await db().prepare("SELECT p.id,p.kind,p.caption,p.slot,u.handle FROM review_photos p JOIN users u ON p.owner=u.id ORDER BY p.created,p.id LIMIT 30").all();
     const reports=await db().prepare("SELECT r.*,u.handle FROM reports r JOIN users u ON u.id=r.member ORDER BY r.created LIMIT 30").all();
     const reported=await db().prepare("SELECT p.id,p.caption,u.handle FROM posts p JOIN users u ON u.id=p.author JOIN post_reports r ON r.post=p.id GROUP BY p.id ORDER BY min(r.created) LIMIT 30").all();
     return json({photos:photos.results,reports:reports.results,reported:reported.results});
   }
   const row=await db().prepare(action==="reportedPhoto"?"SELECT photo AS object FROM posts WHERE id=?1 AND EXISTS(SELECT 1 FROM post_reports WHERE post=?1)":"SELECT object FROM review_photos WHERE id=?").bind(url.searchParams.get("id")).first<{object:string}>();
   const image=row && await env.BUCKET!.get(row.object);
   if(!image)return json({error:"Photo unavailable"},404);
   return new Response(image.body,{headers:{"Content-Type":image.httpMetadata?.contentType??"image/jpeg","Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
 }
 if(action==="avatar"){
   if(!me)return json({error:"Create your profile first"},403);
   const version=url.searchParams.get("v");
   if(!version||!/^[-a-f0-9]{36}$/.test(version))return json({error:"Picture not found"},404);
   const row=await db().prepare(muted+"SELECT avatar FROM users WHERE id NOT IN muted AND id=? AND avatar=?").bind(u.userId,u.userId,url.searchParams.get("id"),version).first();
   if(!row)return json({error:"Picture not found"},404);
   const image=await env.BUCKET!.get("avatars/"+version);
   if(!image)return json({error:"Picture not found"},404);
   return new Response(image.body,{headers:{"Content-Type":image.httpMetadata?.contentType||"image/jpeg","Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
 }
 if(action==="photo"){
 const post=await db().prepare(`SELECT p.photo FROM posts p WHERE p.id=? AND ${visible}`).bind(url.searchParams.get("id"),u.userId,u.userId,u.userId,u.userId).first<{photo:string}>();
 if(!post)return json({error:"Photo not found"},404);const image=await env.BUCKET!.get(post.photo);if(!image)return json({error:"Photo not found"},404);
 return new Response(image.body,{headers:{"Content-Type":image.httpMetadata?.contentType||"image/jpeg","Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
 }
 if(!me)return json({authenticated:true,me:null});
 if(action==="highlights"){
   const owner=url.searchParams.get("id");
   const rows=await db().prepare(`SELECT p.id,p.slot FROM highlights p WHERE p.author=? AND ${visible}`)
     .bind(owner,u.userId,u.userId,u.userId,u.userId).all<{id:string;slot:string}>();
   const slots=prompts.map(prompt=>({...prompt,photo:rows.results.find(r=>r.slot===prompt.id)?.id??null}));
   return json(owner===u.userId?slots:slots.filter(s=>s.photo));
 }
 if(action==="highlightPhoto"){
   const row=await db().prepare(`SELECT p.id FROM highlights p WHERE p.id=? AND ${visible}`)
     .bind(url.searchParams.get("id"),u.userId,u.userId,u.userId,u.userId).first<{id:string}>();
   const object=row && await env.BUCKET!.get("highlights/"+row.id);
   if(!object)return json({error:"Photo not found"},404);
   return new Response(object.body,{headers:{"Content-Type":object.httpMetadata?.contentType||"image/jpeg","Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
 }
 if(action==="activityItem"){
   const item=await db().prepare(`SELECT a.id,a.kind,a.post,u.handle,1 total,a.seen FROM activity a JOIN users u ON u.id=a.actor
     WHERE a.id=? AND a.recipient=? AND a.hidden=0`).bind(url.searchParams.get("id"),u.userId).first();
   return item?json(item):json({error:"Activity no longer available"},404);
 }
 if(action==="badge")return json({unread:!!await db().prepare("SELECT 1 FROM activity WHERE recipient=? AND hidden=0 AND seen=0 LIMIT 1").bind(u.userId).first()});
 if(action==="activity"){
   const before=Number(url.searchParams.get("before")??Number.MAX_SAFE_INTEGER);
   if(!Number.isSafeInteger(before)||before<1)return json({error:"Invalid cursor"},400);
   return json(await inbox(db(),u.userId,before));
 }
 if(action==="comments"){
   const id=url.searchParams.get("id"), before=Number(url.searchParams.get("before") ?? Number.MAX_SAFE_INTEGER);
   if(!Number.isSafeInteger(before)||before<1)return json({error:"Invalid comment cursor"},400);
   const access=[id,u.userId,u.userId,u.userId,u.userId];
   const [post,page]=await db().batch([
     db().prepare(`SELECT p.id FROM posts p WHERE p.id=? AND ${visible}`).bind(...access),
     db().prepare(muted+`SELECT c.id,c.body,u.handle,c.author FROM posts p JOIN comments c ON c.post=p.id
       JOIN users u ON u.id=c.author WHERE p.id=? AND ${visible} AND c.author NOT IN muted AND c.id<? ORDER BY c.id DESC LIMIT 31`).bind(u.userId,u.userId,...access,before)
   ]);
   if(!post.results.length)return json({error:"Post not found"},404);
   return json({comments:page.results.slice(0,30).reverse(),more:page.results.length>30});
 }
 if(action==="member"){
   const member=await db().prepare(muted+`SELECT id,name,handle,bio,avatar,
     (id=? OR EXISTS(SELECT 1 FROM friendships WHERE status='accepted'
       AND ((sender=? AND recipient=users.id) OR (recipient=? AND sender=users.id)))) AS can_view
     FROM users WHERE handle=? AND id NOT IN muted`).bind(u.userId,u.userId,u.userId,u.userId,u.userId,url.searchParams.get("handle")).first();
   return member?json(member):json({error:"Profile not found"},404);
 }
 if(action==="search"){await checkHourlyLimit(db(),u.userId,"search");const q=(url.searchParams.get("q")||"").replace(/^@/,"").toLowerCase();if(q.length<2)return json({users:[]});const rows=await db().prepare(muted+"SELECT id,name,handle,bio,avatar FROM users WHERE id NOT IN muted AND id!=? AND substr(handle,1,length(?))=? LIMIT 20").bind(u.userId,u.userId,u.userId,q,q).all();return json({users:rows.results});}
 // Read only the two newest comments for each visible feed post using the post/id index.
 const profilePhotos=action==="mine" || action==="memberPhotos";
 const previewField=profilePhotos?"":`(SELECT json_group_array(json_object('id',id,'handle',handle,'body',body))
   FROM (SELECT c.id, u.handle, substr(c.body,1,180) AS body FROM comments c JOIN users u ON u.id=c.author
         WHERE c.post=p.id AND c.author NOT IN muted ORDER BY c.id DESC LIMIT 2)) AS previews_json,`;
 const postFields=muted+`SELECT ${previewField} p.id,p.caption,p.created_at,u.name,u.handle,u.avatar,p.author,
   (SELECT count(*) FROM likes WHERE post=p.id AND author NOT IN muted) AS like_count,
   EXISTS(SELECT 1 FROM likes WHERE post=p.id AND author=?) AS liked,
   (SELECT count(*) FROM comments WHERE post=p.id AND author NOT IN muted) AS comment_count FROM posts p JOIN users u ON u.id=p.author`;
 if(action==="post"){
   const post=await db().prepare(`${postFields} WHERE p.id=? AND ${visible}`).bind(u.userId,u.userId,u.userId,url.searchParams.get("id"),u.userId,u.userId,u.userId,u.userId).first();
   if(!post)return json({error:"Post no longer available"},404);
   const {previews_json,...fields}=post;
   return json({...fields,preview_comments:JSON.parse(String(previews_json)).reverse()});
 }
 if(profilePhotos){
   const cursor=Number(url.searchParams.get("time")??Number.MAX_SAFE_INTEGER);
   if(!Number.isSafeInteger(cursor))return json({error:"Invalid cursor"},400);
   const page=await db().prepare(`${postFields} WHERE p.author=? AND ${visible} AND (p.created_at,p.id)<(?,?) ORDER BY p.created_at DESC,p.id DESC LIMIT 31`)
     .bind(u.userId,u.userId,u.userId,action==="mine"?u.userId:url.searchParams.get("id"),u.userId,u.userId,u.userId,u.userId,cursor,url.searchParams.get("before")??"").all();
   return json({posts:page.results.slice(0,30),more:page.results.length>30});
 }
 const feed=await db().prepare(`${postFields} WHERE ${visible} ORDER BY p.created_at DESC,p.id DESC LIMIT 100`).bind(u.userId,u.userId,u.userId,u.userId,u.userId,u.userId,u.userId).all();
 const friends=await db().prepare("SELECT f.*,u.name,u.handle,u.bio,u.avatar FROM friendships f JOIN users u ON u.id=CASE WHEN f.sender=? THEN f.recipient ELSE f.sender END WHERE f.sender=? OR f.recipient=? ORDER BY f.created_at DESC").bind(u.userId,u.userId,u.userId).all();
 const posts=feed.results.map(({previews_json,...post})=>({...post,preview_comments:JSON.parse(String(previews_json)).reverse()}));
 const unread=!!await db().prepare("SELECT 1 FROM activity WHERE recipient=? AND hidden=0 AND seen=0 LIMIT 1").bind(u.userId).first();
 const pending=await db().prepare("SELECT id,kind,slot,caption FROM review_photos WHERE owner=? ORDER BY created LIMIT 100").bind(u.userId).all();
 const blocked=await db().prepare("SELECT u.id,u.handle FROM member_blocks b JOIN users u ON b.target=u.id WHERE b.owner=? ORDER BY u.handle").bind(u.userId).all();
 return json({authenticated:true,me,posts,pending:pending.results,blocked:blocked.results,friends:friends.results,unread});
 }catch(e){if(e instanceof RequestProblem)return json({error:e.message},e.status);console.error(e);return json({error:"Couldn't load Blub. Please try again."},500)}}
export async function POST(req:Request){try{
 const origin=req.headers.get("origin");if(origin&&origin!==new URL(req.url).origin)return json({error:"Request not allowed"},403);
 const {u,me}=await profile();if(!u)return json({error:"Sign in to continue"},401);
 const type=req.headers.get("content-type")||"";
 const mediaType=type.split(";")[0].trim().toLowerCase();
 const multipart=mediaType==="multipart/form-data";
 if(!multipart && mediaType!=="application/json")return json({error:"Unsupported request format"},415);
 if(multipart)await checkHourlyLimit(db(),u.userId,"upload");
 const bounded=await limitedBody(req,multipart?9*1024*1024:32*1024);
 let form:FormData|undefined;
 let fields:unknown;
 try {
   if(multipart)form=await bounded.formData();
   else fields=await bounded.json();
 }catch{return json({error:"Invalid request body"},400);}
 if(!multipart && (!fields || typeof fields!=="object" || Array.isArray(fields) ||
   Object.values(fields).some(value=>typeof value!=="string")))return json({error:"Invalid request fields"},400);
 if(form && form.get("action")!=="profile"){
 if(!me)return json({error:"Create your profile first"},400);
 const photo=form.get("photo");const caption=String(form.get("caption")||"").trim();
 if(!(photo instanceof File)||!photo.size||photo.size>8*1024*1024||caption.length>1500)return json({error:"Add a photo up to 8 MB and a caption up to 1,500 characters"},400);
 const {bytes:b,mime}=cleanPhoto(new Uint8Array(await photo.arrayBuffer()));
 if(form.get("action")==="highlight"){
   const slot=String(form.get("slot"));
   if(!prompts.some(p=>p.id===slot))return json({error:"Unknown prompt"},400);
   await queuePhoto(env,u.userId,"highlight",slot,"",b,mime);
 }else{
   await queuePhoto(env,u.userId,"post",null,caption,b,mime);
 }
 return json({ok:true,pending:true});
 }
 const data=(form ? Object.fromEntries(form) : fields) as Record<string,string>;
 if(data.action==="profile"){
 const name=String(data.name||"").trim(),handle=String(data.handle||"").trim().toLowerCase(),bio=String(data.bio||"").trim();
 if(!name||name.length>50||!/^([a-z0-9_]{3,24})$/.test(handle)||bio.length>200)return json({error:"Use a name up to 50 characters and a handle with 3–24 letters, numbers, or underscores"},400);
 const exists=await db().prepare("SELECT id FROM users WHERE handle=? AND id!=?").bind(handle,u.userId).first();if(exists)return json({error:"That handle is taken. Try another."},409);
 const save=db().prepare("INSERT INTO users (id,name,handle,bio,created_at) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,handle=excluded.handle,bio=excluded.bio").bind(u.userId,name,handle,bio,Date.now());
 const avatar=form?.get("avatar");
 if(avatar instanceof File && avatar.size){
   if(avatar.size>1024*1024)return json({error:"Choose a profile picture under 1 MB"},400);
   const {bytes,mime}=cleanPhoto(new Uint8Array(await avatar.arrayBuffer()));
   await queuePhoto(env,u.userId,"avatar","avatar","",bytes,mime,save);
   return json({ok:true,pending:true});
 }
 await save.run();return json({ok:true});
 }
 if(!me)return json({error:"Create your profile first"},400);
 if(data.action==="reportPost"){
   await checkHourlyLimit(db(),u.userId,"report");
   const result=await db().prepare(`INSERT INTO post_reports(reporter,post,created) SELECT ?,p.id,? FROM posts p
     WHERE p.id=? AND p.author<>? AND ${visible} ON CONFLICT(reporter,post) DO UPDATE SET created=excluded.created`)
     .bind(u.userId,Date.now(),data.id,u.userId,u.userId,u.userId,u.userId,u.userId).run();
   return result.meta.changes?json({ok:true}):json({error:"Post unavailable"},404);
 }
 if(data.action==="resolvePost"){
   if(!reviewer(env,u.userId))return json({error:"Unavailable"},403);
   if(data.decision==="remove")await db().prepare("DELETE FROM posts WHERE id=?1 AND EXISTS(SELECT 1 FROM post_reports WHERE post=?1)").bind(data.id).run();
   else if(data.decision==="keep")await db().prepare("DELETE FROM post_reports WHERE post=?").bind(data.id).run();
   else return json({error:"Invalid decision"},400);
   return json({ok:true});
 }
 if(data.action==="reviewDecision" || data.action==="resolveReport"){
   if(!reviewer(env,u.userId))return json({error:"Unavailable"},403);
   if(data.action==="reviewDecision"){
     if(!["approve","reject"].includes(data.decision))return json({error:"Invalid decision"},400);
     await decidePhoto(db(),data.id,data.decision==="approve");
   }else{
     await db().prepare("DELETE FROM reports WHERE reporter=? AND member=? AND created=?").bind(data.reporter,data.member,data.created).run();
   }
   return json({ok:true});
 }
 if(data.action==="cancelPhoto"){
   await db().batch([
     db().prepare("INSERT OR IGNORE INTO media_cleanup SELECT object FROM review_photos WHERE id=? AND owner=?").bind(data.id,u.userId),
     db().prepare("DELETE FROM review_photos WHERE id=? AND owner=?").bind(data.id,u.userId)
   ]);
   return json({ok:true});
 }
 if(data.action==="deleteAccount"){
   if(data.handle!==me.handle)return json({error:"Enter your current handle to confirm"},400);
   await deleteProfile(db(),u.userId);return json({ok:true});
 }
 if(data.action==="request"||data.action==="comment"||data.action==="report")
   await checkHourlyLimit(db(),u.userId,data.action);
 if(data.action==="block" || data.action==="unblock"){
   if(!data.user || data.user===u.userId)return json({error:"Invalid member"},400);
   if(data.action==="unblock"){
     await db().prepare("DELETE FROM member_blocks WHERE owner=? AND target=?").bind(u.userId,data.user).run();
   }else{
     await db().batch([
       db().prepare("INSERT OR IGNORE INTO member_blocks(owner,target) SELECT ?,id FROM users WHERE id=?").bind(u.userId,data.user),
       db().prepare("DELETE FROM friendships WHERE (sender=? AND recipient=?) OR (recipient=? AND sender=?)").bind(u.userId,data.user,data.user,u.userId),
     ]);
   }
   return json({ok:true});
 }
 if(data.action==="report"){
   const details=(data.details??"").trim();
   if(!details || details.length>1000 || data.user===u.userId)return json({error:"Describe the concern in up to 1,000 characters."},400);
   const result=await db().prepare(`INSERT INTO reports(reporter,member,details,created)
     SELECT ?,id,?,? FROM users WHERE id=? ON CONFLICT(reporter,member)
     DO UPDATE SET details=excluded.details,created=excluded.created`).bind(u.userId,details,Date.now(),data.user??"").run();
   return result.meta.changes?json({ok:true}):json({error:"Member not found"},404);
 }
 if(data.action==="removeHighlight"){
   const row=await db().prepare("DELETE FROM highlights WHERE author=? AND id=? RETURNING id").bind(u.userId,data.id).first<{id:string}>();
   if(!row)return json({error:"Answer not found"},404);
   await env.BUCKET!.delete("highlights/"+row.id);
   return json({ok:true});
 }
 if(data.action==="deleteComment"){
   const result=await db().prepare("DELETE FROM comments WHERE id=? AND post=? AND author=?").bind(data.commentId,data.id,u.userId).run();
   return result.meta.changes?json({ok:true}):json({error:"Comment not found"},404);
 }
 if(data.action==="readActivity"){
   const ids=String(data.ids??"").split(",").map(Number);
   if(ids.length>40||ids.some(id=>!Number.isSafeInteger(id)||id<1))return json({error:"Invalid activity"},400);
   await db().prepare(`WITH opened AS MATERIALIZED (
     SELECT id,kind,post FROM activity WHERE recipient=? AND id IN (SELECT value FROM json_each(?))
   ) UPDATE activity SET seen=1 WHERE recipient=? AND seen=0 AND
     (id IN (SELECT id FROM opened) OR (kind='like' AND EXISTS(
       SELECT 1 FROM opened o WHERE o.kind='like' AND o.post=activity.post AND o.id>=activity.id)))`)
     .bind(u.userId,JSON.stringify(ids),u.userId).run();
   return json({ok:true});
 }
 if(data.action==="digest"){
   if(!["on","off"].includes(data.value))return json({error:"Invalid preference"},400);
   return await setDigest(db(),u.userId,u.email,data.value==="on")?json({ok:true}):json({error:"Your account needs a verified email"},400);
 }
 if(data.action==="device"||data.action==="detach"){
   if(!/^[a-f0-9]{32,512}$/.test(data.token??""))return json({error:"Invalid device token"},400);
   if(data.action==="detach")await db().prepare("DELETE FROM notification_devices WHERE token=? AND owner=?").bind(data.token,u.userId).run();
   else {
     if(!["sandbox","production"].includes(data.environment))return json({error:"Invalid push environment"},400);
     await db().batch([db().prepare("DELETE FROM notification_devices WHERE token=? AND (owner<>? OR environment<>?)").bind(data.token,u.userId,data.environment),
       db().prepare("INSERT OR IGNORE INTO notification_devices(token,owner,environment,since) VALUES(?,?,?,?)").bind(data.token,u.userId,data.environment,Date.now())]);
   }
   return json({ok:true});
 }
 if(["like","unlike","comment"].includes(data.action)){
   if(typeof data.id!=="string")return json({error:"Post not found"},404);
   const access=[data.id,u.userId,u.userId,u.userId,u.userId];
   const allowed=`FROM posts p WHERE p.id=? AND ${visible}`;
   let write;
   if(data.action==="comment"){
     const body=typeof data.body==="string"?data.body.trim():"";
     if(!body||body.length>1000)return json({error:"Write a comment of up to 1,000 characters"},400);
     if(typeof data.requestId!=="string"||!/^[-a-zA-Z0-9]{1,64}$/.test(data.requestId))return json({error:"Invalid comment request"},400);
     write=db().prepare(`INSERT INTO comments(post,author,body,request_id) SELECT p.id,?,?,? ${allowed}
       ON CONFLICT(post,author,request_id) DO NOTHING`).bind(u.userId,body,data.requestId,...access);
   }else if(data.action==="like"){
     write=db().prepare(`INSERT INTO likes(post,author) SELECT p.id,? ${allowed}
       ON CONFLICT(post,author) DO NOTHING`).bind(u.userId,...access);
   }else{
     write=db().prepare(`DELETE FROM likes WHERE author=? AND post IN (SELECT p.id ${allowed})`).bind(u.userId,...access);
   }
   const kind=data.action==="comment"?"comment":"like";
   const key=JSON.stringify([kind,data.id,u.userId,kind==="comment"?data.requestId:""]);
   const activity=data.action==="unlike"?[db().prepare("UPDATE activity SET hidden=1,seen=1 WHERE event_key=? AND actor=?").bind(key,u.userId)]:
     eventWrites(db(),key,db().prepare(`INSERT INTO activity(event_key,recipient,actor,friendship,kind,post,comment,created)
       SELECT ?,p.author,?,f.id,?,p.id,c.id,? FROM posts p JOIN friendships f
       ON ((f.sender=p.author AND f.recipient=?) OR (f.recipient=p.author AND f.sender=?)) AND f.status='accepted'
       LEFT JOIN comments c ON c.post=p.id AND c.author=? AND c.request_id=?
       WHERE p.id=? AND p.author<>? AND (?='like' OR c.id IS NOT NULL)
       ON CONFLICT(event_key) DO UPDATE SET hidden=0`).bind(key,u.userId,kind,Date.now(),u.userId,u.userId,u.userId,kind==="comment"?data.requestId:null,data.id,u.userId,kind),kind==="comment");
   const [post]=await db().batch([db().prepare(`SELECT p.id ${allowed}`).bind(...access),write,...activity]);
   return post.results.length?json({ok:true}):json({error:"Post not found"},404);
 }
 if(data.action==="request"){
 if(data.user===u.userId)return json({error:"That's you!"},400);
 if(!await db().prepare(muted+"SELECT id FROM users WHERE id=? AND id NOT IN muted").bind(u.userId,u.userId,data.user).first())return json({error:"Person not found"},404);
 const pair=[u.userId,data.user].sort().join(":");
 const key="request:"+pair;
 await db().batch([db().prepare(muted+"INSERT OR IGNORE INTO friendships (id,sender,recipient,status,created_at) SELECT ?,?,?,'pending',? WHERE ? NOT IN muted").bind(u.userId,u.userId,pair,u.userId,data.user,Date.now(),data.user),
   ...eventWrites(db(),key,db().prepare(`INSERT OR IGNORE INTO activity(event_key,recipient,actor,friendship,kind,created)
   SELECT ?,recipient,sender,id,'request',created_at FROM friendships WHERE id=? AND sender=? AND status='pending'`).bind(key,pair,u.userId),true)]);
 return json({ok:true});
 }
 if(data.action==="accept")await db().batch([
   db().prepare(`INSERT OR IGNORE INTO activity(event_key,recipient,actor,friendship,kind,created)
     SELECT ?,sender,recipient,id,'accepted',? FROM friendships WHERE id=? AND recipient=? AND status='pending'`).bind("accepted:"+data.id,Date.now(),data.id,u.userId),
   db().prepare("DELETE FROM activity WHERE friendship=? AND kind='request' AND recipient=?").bind(data.id,u.userId),
   db().prepare("UPDATE friendships SET status='accepted' WHERE id=? AND recipient=? AND status='pending'").bind(data.id,u.userId)]);
 else if(data.action==="remove")await db().prepare("DELETE FROM friendships WHERE id=? AND (sender=? OR recipient=?)").bind(data.id,u.userId,u.userId).run();
 else if(data.action==="delete"){
 const post=await db().prepare("SELECT photo FROM posts WHERE id=? AND author=?").bind(data.id,u.userId).first<{photo:string}>();if(!post)return json({error:"Post not found"},404);
 await db().prepare("DELETE FROM posts WHERE id=? AND author=?").bind(data.id,u.userId).run();await env.BUCKET!.delete(post.photo);
 }else return json({error:"Unknown action"},400);
 return json({ok:true});
 }catch(e){if(e instanceof RequestProblem)return json({error:e.message},e.status);console.error(e);return json({error:"Couldn't save that. Please try again."},500)}}

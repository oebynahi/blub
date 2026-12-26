"use client";
import {useEffect,useState} from "react";

type Photo = {id:string; kind:string; caption:string; slot:string|null; handle:string};
type Report = {reporter:string;member:string;created:number;details:string;handle:string};
type Queue = {photos:Photo[];reports:Report[];reported:Pick<Photo,"id"|"handle"|"caption">[]};

export default function ReviewPage(){
  const [queue,setQueue]=useState<Queue>(),[error,setError]=useState(""),[working,setWorking]=useState(false);
  async function load(){
    const res=await fetch("/api/blub?action=review",{cache:"no-store"});
    const data=await res.json() as Queue;
    if(!res.ok || !Array.isArray(data.photos))throw Error("Sign in with a Blub reviewer account.");
    setQueue(data);setError("");
  }
  useEffect(()=>{void load().catch(e=>setError(e.message));},[]);
  async function update(fields:Record<string,string>){
    setWorking(true);
    try{
      const res=await fetch("/api/blub",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(fields)});
      if(!res.ok)throw Error((await res.json() as {error:string}).error);
      await load();
    }catch(e){setError((e as Error).message)}finally{setWorking(false)}
  }
  return <main style={{maxWidth:680,margin:"auto",padding:"2rem 1rem"}}><a href="/feed">Back to Blub</a><h1>Review</h1>
    {error&&<p role="alert">{error}</p>}
    <button className="secondary" disabled={working} onClick={()=>void load().catch(e=>setError(e.message))}>Refresh</button>
    {queue&&<><h2>Pending photos</h2>{!queue.photos.length&&<p>Queue clear.</p>}
      {queue.photos.map(p=><article key={p.id}><p>@{p.handle} · {p.kind} {p.kind==="highlight"&&p.slot}</p>
        <img alt="Submitted for review" loading="lazy" style={{width:"100%",maxHeight:400,objectFit:"contain"}} src={"/api/blub?action=reviewPhoto&id="+encodeURIComponent(p.id)}/>
        <p>{p.caption}</p>{["approve","reject"].map(decision=><button className="secondary" disabled={working} key={decision}
          onClick={()=>void update({action:"reviewDecision",id:p.id,decision})}>{decision==="approve"?"Approve":"Reject"}</button>)}
      </article>)}
      <h2>Reported posts</h2>{!queue.reported.length&&<p>No reported posts.</p>}
      {queue.reported.map(p=><article key={p.id}><strong>@{p.handle}</strong>
        <img loading="lazy" style={{width:"100%",maxHeight:400,objectFit:"contain"}} alt="Reported post" src={"/api/blub?action=reportedPhoto&id="+encodeURIComponent(p.id)}/><p>{p.caption}</p>
        <button className="secondary" disabled={working} onClick={()=>void update({action:"resolvePost",id:p.id,decision:"keep"})}>Keep post</button>
        <button className="secondary" disabled={working} onClick={()=>{if(window.confirm("Remove this post and its comments?"))void update({action:"resolvePost",id:p.id,decision:"remove"})}}>Remove post</button>
      </article>)}
      <h2>Member reports</h2>{!queue.reports.length&&<p>No open reports.</p>}
      {queue.reports.map(r=><article key={r.reporter+r.member}><strong>@{r.handle}</strong><p>{r.details}</p>
        <button className="secondary" disabled={working} onClick={()=>void update({action:"resolveReport",reporter:r.reporter,member:r.member,created:String(r.created)})}>Mark resolved</button></article>)}</>}
  </main>
}

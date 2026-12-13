const hostname = 'www.tarivia.de';
const locationId = 'uGJsQ3CWvFTraTfrRgjC';
const issuer = 'c3-tarivia-pages-v1';
const origin = `https://${hostname}`;
const audience = 'master12-customer-bff-v1';

type Claims = {
  version: 2; issuer: string; audience: string; hostname: string; locationId: string;
  method: 'POST'; pathname: string; bodySha256: string; nonce: string; issuedAtMs: number;
  expiresAtMs: number; cookieSha256: string;
};
type Env = {
  C3_TARIVIA_RECEIVER?: { invoke(request: Request, attestation: { claims: Claims; signature: string }): Promise<Response> };
  C3_TARIVIA_SIGNER?: { sign(message: Uint8Array): Promise<string> };
};
const routes = new Map([
  ['offer','/api/customer/order/offer'],
  ['setting-prefill','/api/customer/order/setting-prefill'],
  ['closing-view','/api/customer/order/closing-view'],
  ['original-bootstrap','/api/customer/original/bootstrap'],
  ['original-exchange','/api/customer/original/exchange'],
  ['original-setting','/api/customer/original/setting'],
  ['closing-manifest','/api/customer/original/closing/manifest'],
  ['closing-answers','/api/customer/original/closing/answers'],
  ['journey-signing-download','/api/customer/original/journey/signing/download'],
  ['journey-signing-finalized-status','/api/customer/original/journey/signing/finalized-status'],
  ['journey-signing-reconcile','/api/customer/original/journey/signing/reconcile'],
  ['journey-signing-claim','/api/customer/original/journey/signing/claim'],
  ['journey-signing-ready','/api/customer/original/journey/signing/ready'],
  ['journey-signing-capture','/api/customer/original/journey/signing/capture'],
  ['journey-signing-review','/api/customer/original/journey/signing/review'],
  ['journey-signing-confirm-handover','/api/customer/original/journey/signing/confirm-handover'],
  ['journey-signing-participants','/api/customer/original/journey/signing/participants'],
  ['journey-signing-activate','/api/customer/original/journey/signing/activate'],
  ['journey-signing-state','/api/customer/original/journey/signing/state'],
  ['journey-signing-open','/api/customer/original/journey/signing/open'],
  ['journey-closing-snapshot','/api/customer/original/journey/closing/snapshot'],
  ['journey-closing-continue','/api/customer/original/journey/closing/continue'],
  ['journey-closing-answers','/api/customer/original/journey/closing/answers'],
  ['journey-setting-original','/api/customer/original/journey/setting/original'],
  ['journey-closing-choices-state','/api/customer/original/journey/closing/choices-state'],
  ['journey-closing-choices','/api/customer/original/journey/closing/choices'],
  ['journey-recommendation-offers','/api/customer/original/journey/recommendation/offers'],
  ['journey-recommendation-select','/api/customer/original/journey/recommendation/select'],
  ['journey-recommendation-presented','/api/customer/original/journey/recommendation/presented'],
  ['journey-closing-manifest','/api/customer/original/journey/closing/manifest'],
  ['journey-closing-prepare','/api/customer/original/journey/closing/prepare'],
]);
const grant = '__Host-customer_original_order';
const session = '__Host-customer_flow';
const headers = () => new Headers({
  'content-type':'application/json; charset=utf-8','cache-control':'no-store','referrer-policy':'no-referrer',
  'x-content-type-options':'nosniff',
});
const unavailable = (status: number) => Response.json({error:status===404?'Not found':'Unavailable'}, {status,headers:headers()});
const opaque = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
function readCookie(request: Request, name: string, prefix: string) {
  const raw=request.headers.get('cookie')??'';
  if(raw.length>4096)return null;
  const matching=raw.split(';').map(value=>value.trim()).filter(value=>value.split('=',1)[0].trim()===name);
  if(matching.length!==1||!matching[0].startsWith(name+'='))return null;
  const value=matching[0].slice(name.length+1);
  return value.startsWith(prefix)&&opaque.test(value.slice(prefix.length))?matching[0]:null;
}
const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');
const sha = async (value: Uint8Array<ArrayBuffer>) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',value)), byte=>byte.toString(16).padStart(2,'0')).join('');

async function bodyBytes(request:Request, limit:number) {
  const reader=request.body?.getReader();
  if(!reader)return null;
  const chunks:Uint8Array[]=[];
  let length=0;
  try {
    while(true){
      const {value,done}=await reader.read();
      if(done)break;
      length+=value.byteLength;
      if(length>limit){void reader.cancel().catch(()=>{});return null;}
      chunks.push(value);
    }
    const result=new Uint8Array(length);
    let offset=0;
    for(const chunk of chunks){result.set(chunk,offset);offset+=chunk.byteLength;}
    return result;
  } finally {reader.releaseLock();}
}

function copyCookies(response:Response, destination:Headers, operation:string, hasCookie:boolean) {
  const values=response.headers.getSetCookie();
  if(!['original-bootstrap','original-setting','original-exchange'].includes(operation))return values.length===0;
  const positive = (value:string,name:string,prefix:string,max:number) => {
    const match = new RegExp(`^${name}=${prefix}([A-Za-z0-9_-]{43}); Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=([1-9][0-9]{0,2})$`).exec(value);
    return match&&opaque.test(match[1])&&Number(match[2])<=max;
  };
  if(operation==='original-bootstrap'){
    if(response.status===200)return hasCookie&&values.length===0;
    if(hasCookie||response.status!==201||values.length!==1||!positive(values[0],session,'cf1_',900))return false;
  }else if(operation==='original-setting'){
    if(values.length!==1||!positive(values[0],grant,'og1_',180))return false;
  }else if(values.length!==2||!positive(values[0],session,'cf1_',900)||
    values[1]!==grant+'=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0')return false;
  for(const cookie of values)destination.append('set-cookie',cookie);
  return true;
}

type Context = {request:Request;env:Env;params:{operation?:string|string[]}};
export async function onRequestPost({request,env,params}:Context):Promise<Response>{
  try{
    const operation=params.operation;
    const pathname=typeof operation==='string'?routes.get(operation):undefined;
    const url=new URL(request.url);
    if(!pathname||typeof operation!=='string'||url.pathname!==`/api/order/${operation}`||url.origin!==origin||
      url.search||url.hash||url.username||url.password||request.headers.get('origin')!==origin||
      request.headers.get('x-customer-flow-request')!=='1'||
      request.headers.get('sec-fetch-site')&&request.headers.get('sec-fetch-site')!=='same-origin'||
      request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json'||
      request.headers.has('content-encoding'))return unavailable(404);

    const signer=env.C3_TARIVIA_SIGNER;
    const receiver=env.C3_TARIVIA_RECEIVER;
    if(typeof signer?.sign!=='function'||typeof receiver?.invoke!=='function')return unavailable(503);
    const bootstrap=operation==='original-bootstrap';
    const exchange=operation==='original-exchange';
    const cookie=exchange?readCookie(request,grant,'og1_'):readCookie(request,session,'cf1_');
    const cookieNames=(request.headers.get('cookie')??'').split(';').map(part=>part.split('=',1)[0].trim());
    if(!cookie&&(!bootstrap||cookieNames.includes(session)||cookieNames.includes(grant)))return unavailable(404);
    if(bootstrap&&cookieNames.includes(grant))return unavailable(404);
    const journey=operation.startsWith('journey-');
    const pdf=operation==='journey-signing-review'||operation==='journey-signing-download';
    const limit=operation==='original-setting'||operation==='journey-signing-capture'?512*1024:
      operation==='closing-answers'||operation==='journey-closing-answers'||operation==='journey-closing-continue'?64*1024:1024;
    const bytes=await bodyBytes(request,limit);
    if(!bytes)return unavailable(400);
    if(bootstrap&&new TextDecoder().decode(bytes)!=='{}')return unavailable(400);
    const issuedAtMs=Date.now();
    const [bodySha256,cookieSha256]=await Promise.all([sha(bytes),sha(new TextEncoder().encode(cookie??''))]);
    const nonce='ni1_'+encode(crypto.getRandomValues(new Uint8Array(32)));
    const expiresAtMs=issuedAtMs+30000;
    const claims:Claims={version:2,issuer,audience,hostname,locationId,method:'POST',
      pathname,bodySha256,nonce,issuedAtMs,expiresAtMs,cookieSha256};
    const message=new TextEncoder().encode(JSON.stringify(['master12-private-invocation-v2',2,issuer,audience,
      hostname,locationId,'POST',pathname,bodySha256,nonce,issuedAtMs,expiresAtMs,cookieSha256]));
    const signature=await signer.sign(message);
    const forwarded=new Request(origin+pathname,{method:'POST',body:bytes,headers:{
      'content-type':'application/json','x-customer-flow-request':'1',origin,...(cookie?{cookie}:{}),
    }});
    const result=await receiver.invoke(forwarded,{claims,signature});
    if(result.status>=300&&result.status<400){void result.body?.cancel().catch(()=>{});return unavailable(503);}
    const out=headers();
    if(result.status>=400){
      void result.body?.cancel().catch(()=>{});
      return unavailable([400,404,409,422].includes(result.status)||journey&&[401,403,413].includes(result.status)?result.status:503);
    }
    if(!copyCookies(result,out,operation,Boolean(cookie))){void result.body?.cancel().catch(()=>{});return unavailable(503);}
    if(journey){
      const mime=result.headers.get('content-type')?.split(';')[0].trim();
      const noStore=result.headers.get('cache-control')?.split(',').some(value=>value.trim()==='no-store');
      if(!noStore||mime!==(pdf?'application/pdf':'application/json')){
        void result.body?.cancel().catch(()=>{});return unavailable(503);
      }
      if(pdf){
        const etag=result.headers.get('etag');
        if(!etag||!/^"[a-f0-9]{64}"$/.test(etag)){void result.body?.cancel().catch(()=>{});return unavailable(503);}
        out.set('content-type','application/pdf');
        out.set('etag',etag);
        out.set('content-security-policy',"default-src 'none'; frame-ancestors 'none'");
        const disposition=result.headers.get('content-disposition');
        if(disposition==='attachment; filename="unterschriebener-vertrag.pdf"'||
          disposition==='attachment; filename="demo-test-vertrag.pdf"')out.set('content-disposition',disposition);
      }
    }
    return new Response(result.body,{status:result.status,headers:out});
  }catch{return unavailable(503);}
}

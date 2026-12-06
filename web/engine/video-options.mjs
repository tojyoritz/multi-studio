export class MediaError extends Error {}
export function scalarSchema(p){return p.anyOf?.find(x=>x.type!=='null')||p;}
export function allowedInputs(schema){return Object.fromEntries(Object.entries(schema.properties).filter(([k,p])=>k!=='webhook_url' && ['string','integer','number','boolean'].includes(scalarSchema(p).type) && (k==='num_images' || !/(url|image|reference|file)/.test(k))));}
function validScalar(p,v){
 if(p.anyOf)return p.anyOf.some(s=>validScalar(s,v));
 if(p.type==='null')return v===null;
 if(p.type==='string'&&(typeof v!=='string'||v.length>(p.maxLength||8000)||v.length<(p.minLength||0)))return false;
 if(['integer','number'].includes(p.type)&&(!Number.isFinite(v)||(p.type==='integer'&&!Number.isInteger(v))||(p.minimum!==undefined&&v<p.minimum)||(p.maximum!==undefined&&v>p.maximum)))return false;
 if(p.type==='boolean'&&typeof v!=='boolean')return false;
 return (!p.enum||p.enum.includes(v))&&(p.const===undefined||v===p.const);
}
export function validateInput(model,input){
 if(!input||typeof input!=='object'||Array.isArray(input))throw new MediaError('入力を確認してください。');
 const allowed=allowedInputs(model.schema),out={};
 for(const [k,v]of Object.entries(input)){
  const p=Object.hasOwn(allowed,k)?allowed[k]:null;if(!p)throw new MediaError('対応していない入力項目です。');
  if(v===null)continue;
  if(!validScalar(p,v))throw new MediaError('入力の型・選択項目・数値範囲を確認してください。');
  out[k]=v;
 }
 for(const k of model.schema.required||[])if(out[k]===undefined)throw new MediaError('必須項目を入力してください。');
 if(!out.prompt?.trim())throw new MediaError('プロンプトを入力してください。');return out;
}

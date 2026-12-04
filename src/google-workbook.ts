import { unzipSync } from 'fflate';
import { XMLParser } from 'fast-xml-parser';

const array=(value:any):any[]=>value===undefined?[]:Array.isArray(value)?value:[value];
const literal=(value:any):string=>typeof value==='string'?value:typeof value?.['#text']==='string'?value['#text']:'';
const rich=(value:any):string=>value?.t!==undefined?literal(value.t):array(value?.r).map(run=>literal(run.t)).join('');
const xmlBool=(value:any):boolean=>value!==undefined&&value!==false&&value?.['@_val']!=='0'&&value?.['@_val']!=='false';

const normalizeRgb=(raw:unknown):{hex?:string;unresolved?:boolean}=>{
 if(typeof raw!=='string')return {};
 const hex=raw.trim().replace(/^#/,'').toUpperCase();
 if(/^[0-9A-F]{8}$/.test(hex)){
  if(hex==='00000000')return {unresolved:true};
  // Excel/openpyxl ignore the alpha byte in ARGB cell colors (00RRGGBB renders as #RRGGBB).
  return {hex:'#'+hex.slice(2)};
 }
 if(/^[0-9A-F]{6}$/.test(hex))return {hex:'#'+hex};
 return {};
};

/** OOXML HLS luminance tint adjustment. */
const applyTint=(hex:string,tintRaw:unknown):string=>{
 const tint=Number(tintRaw);
 if(!Number.isFinite(tint)||tint===0)return hex;
 const r=parseInt(hex.slice(1,3),16)/255,g=parseInt(hex.slice(3,5),16)/255,b=parseInt(hex.slice(5,7),16)/255;
 const max=Math.max(r,g,b),min=Math.min(r,g,b),d=max-min;
 let h=0,s=0,l=(max+min)/2;
 if(d!==0){
  s=l>0.5?d/(2-max-min):d/(max+min);
  h=max===r?(g-b)/d+(g<b?6:0):max===g?(b-r)/d+2:(r-g)/d+4;
  h/=6;
 }
 l=tint<0?l*(1+tint):l*(1-tint)+tint;
 l=Math.max(0,Math.min(1,l));
 const hue2rgb=(p:number,q:number,t:number)=>{
  if(t<0)t+=1;if(t>1)t-=1;
  if(t<1/6)return p+(q-p)*6*t;
  if(t<1/2)return q;
  if(t<2/3)return p+(q-p)*(2/3-t)*6;
  return p;
 };
 let r2:number,g2:number,b2:number;
 if(s===0){r2=g2=b2=l;}
 else{
  const q=l<0.5?l*(1+s):l+s-l*s,p=2*l-q;
  r2=hue2rgb(p,q,h+1/3);g2=hue2rgb(p,q,h);b2=hue2rgb(p,q,h-1/3);
 }
 return '#'+[r2,g2,b2].map(v=>Math.max(0,Math.min(255,Math.round(v*255))).toString(16).padStart(2,'0')).join('').toUpperCase();
};

const themeKeys=['lt1','dk1','lt2','dk2','accent1','accent2','accent3','accent4','accent5','accent6','hlink','folHlink'] as const;
const resolveColor=(color:any,themeColors:string[]):{hex?:string;unresolved?:boolean}=>{
 if(!color||typeof color!=='object')return {};
 if(color['@_auto']==='1'||color['@_auto']==='true')return {};
 const rgb=normalizeRgb(color['@_rgb']);
 if(rgb.hex)return {hex:applyTint(rgb.hex,color['@_tint'])};
 if(rgb.unresolved)return {unresolved:true};
 if(color['@_theme']!==undefined){
  const base=themeColors[Number(color['@_theme'])];
  return base?{hex:applyTint(base,color['@_tint'])}:{unresolved:true};
 }
 if(color['@_indexed']!==undefined)return {unresolved:true};
 return {};
};

const extractRichRuns=(item:any,themeColors:string[])=>{
 const runs=array(item?.r);
 if(!runs.length)return undefined;
 const parsed=runs.map(run=>{
  const rPr=run?.rPr;
  const fc=resolveColor(rPr?.color,themeColors);
  const strike=xmlBool(rPr?.strike);
  const bold=xmlBool(rPr?.b);
  const keepColor=fc.hex&&fc.hex!=='#000000';
  return {text:literal(run?.t),...(keepColor?{fontColor:fc.hex}:{}),...(fc.unresolved?{fontColorUnresolved:true}:{}),...(strike?{strike:true}:{}),...(bold?{bold:true}:{})};
 });
 return parsed.some(r=>r.fontColor||r.fontColorUnresolved||r.strike||r.bold)?parsed:undefined;
};

/** Bounded XLSX extraction; no formulas, links or embedded scripts are executed. */
export function parsePublicWorkbook(bytes:Uint8Array) {
 let total=0;
 const files=unzipSync(bytes,{filter:file=>{
  total+=file.originalSize;if(total>100*1024*1024||file.originalSize>10*1024*1024)throw new Error('Workbook expansion limit');
  return /\.xml$|\.rels$/.test(file.name);
 }});
 const parser=new XMLParser({ignoreAttributes:false,parseTagValue:false,parseAttributeValue:false,trimValues:false});
 const xml=(path:string)=>{const data=files[path];if(!data)throw new Error('Missing workbook part');const text=new TextDecoder('utf-8',{fatal:true}).decode(data);if(/<!DOCTYPE|<!ENTITY/i.test(text))throw new Error('Unsupported XML declaration');return parser.parse(text);};
 const workbook=xml('xl/workbook.xml').workbook;
 const relations=array(xml('xl/_rels/workbook.xml.rels').Relationships.Relationship);
 const themeColors:string[]=[];
 const themeRel=relations.find(row=>String(row['@_Type']??'').endsWith('/theme')&&row['@_TargetMode']!=='External');
 const themeTarget=themeRel?String(themeRel['@_Target']):'theme/theme1.xml';
 const themePath=themeTarget.startsWith('/')?themeTarget.slice(1):'xl/'+themeTarget;
 if(!themePath.includes('..')&&files[themePath]){
  try{
   const scheme=xml(themePath)?.['a:theme']?.['a:themeElements']?.['a:clrScheme'];
   for(const [index,name] of themeKeys.entries()){
    const slot=scheme?.['a:'+name];
    const resolved=normalizeRgb(slot?.['a:srgbClr']?.['@_val']??slot?.['a:sysClr']?.['@_lastClr']);
    if(resolved.hex)themeColors[index]=resolved.hex;
   }
  }catch{/* Fallback gracefully when theme XML is malformed; themed colors become unresolved. */}
 }
 const sharedItems=files['xl/sharedStrings.xml']?array(xml('xl/sharedStrings.xml').sst.si):[];
 const shared=sharedItems.map(rich);
 const sharedRichMeta=sharedItems.map(item=>extractRichRuns(item,themeColors));
 const styles=files['xl/styles.xml']?xml('xl/styles.xml').styleSheet:{};
 const formats=new Map(array(styles.numFmts?.numFmt).map(format=>[format['@_numFmtId'],format['@_formatCode']]));
 const fills=array(styles.fills?.fill).map(fill=>{
  const pf=fill?.patternFill;
  const pt=pf?.['@_patternType'];
  if(!pf||!pt||pt==='none'||pt==='gray125')return {};
  const resolved=resolveColor(pf.fgColor??pf.bgColor,themeColors);
  return resolved.hex?{fillColor:resolved.hex}:resolved.unresolved?{fillColorUnresolved:true}:{};
 });
 const fonts=array(styles.fonts?.font).map((font,idx)=>{
  const fc=resolveColor(font?.color,themeColors);
  const strike=xmlBool(font?.strike);
  const bold=xmlBool(font?.b);
  // Suppress noisy default black fontColor on baseline font 0 unless explicitly styled otherwise.
  const keepColor=fc.hex&&!(idx===0&&fc.hex==='#000000');
  return {...(keepColor?{fontColor:fc.hex}:{}),...(fc.unresolved?{fontColorUnresolved:true}:{}),...(strike?{strike:true}:{}),...(bold?{bold:true}:{})};
 });
 const cellStyles=array(styles.cellXfs?.xf);
 const sheets=array(workbook.sheets?.sheet);if(!sheets.length||sheets.length>100)throw new Error('Workbook sheet limit');
 return sheets.map(sheet=>{
  const rel=relations.find(row=>row['@_Id']===sheet['@_r:id']);if(!rel||rel['@_TargetMode']==='External')throw new Error('Invalid worksheet relationship');
  const target=String(rel['@_Target']);const path=target.startsWith('/')?target.slice(1):'xl/'+target;
  if(path.includes('..')||!path.startsWith('xl/worksheets/'))throw new Error('Invalid worksheet path');
  const data=xml(path).worksheet,rows:string[][]=[],cells:Record<string,unknown>={};let count=0;
  for(const row of array(data.sheetData?.row))for(const cell of array(row.c)) {
   if(cell.v===undefined&&cell.f===undefined&&cell.is===undefined)continue;
   const address=String(cell['@_r']),match=/^([A-Z]{1,3})([1-9]\d*)$/.exec(address);if(!match)throw new Error('Invalid cell address');
   const r=Number(match[2])-1,c=[...match[1]].reduce((n,ch)=>n*26+ch.charCodeAt(0)-64,0)-1;
   if(r>=10000||c>=500||++count>100000)throw new Error('Workbook cell limit');
   const raw=literal(cell.v),type=cell['@_t'];let value=type==='s'?shared[Number(raw)]:type==='inlineStr'?rich(cell.is):raw;
   if(value===undefined)throw new Error('Invalid shared string');
   const xf=cellStyles[Number(cell['@_s']??0)];
   const numFmtId=xf?.['@_numFmtId']??'0',format=formats.get(numFmtId);
   const fillMeta=xf?.['@_fillId']!==undefined?fills[Number(xf['@_fillId'])]??{}:{};
   const fontMeta=xf?.['@_fontId']!==undefined?fonts[Number(xf['@_fontId'])]??{}:{};
   const richRuns=type==='s'?sharedRichMeta[Number(raw)]:type==='inlineStr'?extractRichRuns(cell.is,themeColors):undefined;
   const formulaValueMissing=cell.f!==undefined&&cell.v===undefined;
   if((!type||type==='n')&&typeof format==='string'&&/^0+$/.test(format)&&/^\d+$/.test(raw))value=raw.padStart(format.length,'0');
   cells[address]={value,raw,type:type??'n',...(cell.f!==undefined?{formula:literal(cell.f),formulaAttributes:typeof cell.f==='object'?cell.f:undefined}:{}),...(formulaValueMissing?{formulaValueMissing:true}:{}),style:cell['@_s']??'0',numberFormat:format??numFmtId,...fillMeta,...fontMeta,...(richRuns?{hasRichTextStyles:true,richTextRuns:richRuns}:{})};
   if(!rows[r])rows[r]=[];rows[r][c]=value;
  }
  const dense=Array.from({length:rows.length},(_,r)=>Array.from({length:rows[r]?.length??0},(_,c)=>rows[r]?.[c]??''));
  return {id:String(sheet['@_sheetId']),name:String(sheet['@_name']),hidden:sheet['@_state']??'visible',rows:dense,cells,mergedCells:array(data.mergeCells?.mergeCell).map(cell=>cell['@_ref']),hasDrawing:!!data.drawing,columns:data.cols??null,rowProperties:array(data.sheetData?.row).filter(row=>row['@_hidden']==='1').map(row=>row['@_r']),limitations:['Numeric/date display formats other than zero-padding are retained as format metadata, not rendered.','Cell fillColor, fontColor, strike and rich-text run styles are extracted from xl/styles.xml when present; cell colors are author metadata and are not automatically applied to player HTML. Conditional formatting (dxf), images, comments and empty styled cells are not evaluated and require separate inspection.']};
 });
}

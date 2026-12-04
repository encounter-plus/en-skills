import test from 'node:test';
import assert from 'node:assert/strict';
import {zipSync,strToU8} from 'fflate';
import {parsePublicWorkbook} from '../src/google-workbook.ts';
const fixture=(cell='<c r="A1" t="s"><v>0</v></c>')=>zipSync(Object.fromEntries(Object.entries({
 'xl/workbook.xml':'<workbook><sheets><sheet name="Hidden" sheetId="3" state="hidden" r:id="r1"/></sheets></workbook>',
 'xl/_rels/workbook.xml.rels':'<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
 'xl/sharedStrings.xml':'<sst><si><t>001 &amp; &lt;b&gt;text&lt;/b&gt;</t></si></sst>',
 'xl/worksheets/sheet1.xml':`<worksheet><sheetData><row r="1">${cell}</row></sheetData><drawing r:id="drawing1"/></worksheet>`,
 }).map(([key,value])=>[key,strToU8(value)])));
test('public workbook preserves hidden sheets, codes and drawings without executing HTML',()=>{
 const result=parsePublicWorkbook(fixture());assert.equal(result[0].hidden,'hidden');assert.equal(result[0].hasDrawing,true);assert.equal(result[0].rows[0][0],'001 & <b>text</b>');
});
test('workbook bounds sparse coordinates and retains formulas separately',()=>{
 assert.throws(()=>parsePublicWorkbook(fixture('<c r="A9999999"><v>1</v></c>')),/limit/);
 const result=parsePublicWorkbook(fixture('<c r="B1" t="str"><f>CONCAT("00","1")</f><v>001</v></c>'));
 assert.deepEqual(result[0].rows,[['','001']]);assert.equal((result[0].cells.B1 as any).formula,'CONCAT("00","1")');
});
test('workbook decodes fillColor, fontColor, strike, rich-text styles and missing formula values',()=>{
 const styled=zipSync(Object.fromEntries(Object.entries({
  'xl/workbook.xml':'<workbook><sheets><sheet name="Sheet1" sheetId="1" r:id="r1"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels':'<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
  'xl/sharedStrings.xml':'<sst><si><t>Зелёный</t></si><si><t>Зачёркнутый</t></si><si><r><rPr><color rgb="FFFF0000"/></rPr><t>красное</t></r><r><rPr><color rgb="FF0000FF"/></rPr><t> синее</t></r></si></sst>',
  'xl/styles.xml':'<styleSheet><fonts><font/><font><strike/><color rgb="FF888888"/><b/></font></fonts><fills><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF00FF00"/></patternFill></fill></fills><cellXfs><xf fontId="0" fillId="0"/><xf fontId="0" fillId="2"/><xf fontId="1" fillId="0"/></cellXfs></styleSheet>',
  'xl/worksheets/sheet1.xml':'<worksheet><sheetData><row r="1"><c r="A1" t="s" s="1"><v>0</v></c><c r="B1" t="s" s="2"><v>1</v></c><c r="C1" t="s" s="0"><v>2</v></c><c r="D1"><f>A1</f></c></row></sheetData></worksheet>',
 }).map(([key,value])=>[key,strToU8(value)])));
 const sheet=parsePublicWorkbook(styled)[0];
 assert.equal((sheet.cells.A1 as any).fillColor,'#00FF00');
 assert.equal((sheet.cells.B1 as any).strike,true);
 assert.equal((sheet.cells.B1 as any).bold,true);
 assert.equal((sheet.cells.B1 as any).fontColor,'#888888');
 assert.equal((sheet.cells.C1 as any).hasRichTextStyles,true);
 assert.equal((sheet.cells.C1 as any).richTextRuns[0].fontColor,'#FF0000');
 assert.equal((sheet.cells.D1 as any).formulaValueMissing,true);
});

test('workbook decodes single rich-text run, inlineStr, alpha-00 rgb, theme+HLS tint, indexed unresolved and suppresses default black font',()=>{
 const styled=zipSync(Object.fromEntries(Object.entries({
  'xl/workbook.xml':'<workbook><sheets><sheet name="Sheet1" sheetId="1" r:id="r1"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels':'<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/></Relationships>',
  'xl/theme/theme1.xml':'<a:theme><a:themeElements><a:clrScheme><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt2><a:srgbClr val="EEECE1"/></a:lt2><a:dk2><a:srgbClr val="1F497D"/></a:dk2><a:accent1><a:srgbClr val="4F81BD"/></a:accent1></a:clrScheme></a:themeElements></a:theme>',
  'xl/sharedStrings.xml':'<sst><si><r><rPr><strike/><color rgb="00FF0000"/></rPr><t>единственный</t></r></si></sst>',
  'xl/styles.xml':'<styleSheet><fonts><font><color rgb="FF000000"/></font></fonts><fills><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="0000FF00"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor theme="4" tint="0.5"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor indexed="64"/></patternFill></fill></fills><cellXfs><xf fontId="0" fillId="0"/><xf fontId="0" fillId="2"/><xf fontId="0" fillId="3"/><xf fontId="0" fillId="4"/></cellXfs></styleSheet>',
  'xl/worksheets/sheet1.xml':'<worksheet><sheetData><row r="1"><c r="A1" t="s" s="0"><v>0</v></c><c r="B1" t="inlineStr" s="1"><is><r><rPr><b/></rPr><t>инлайн</t></r></is></c><c r="C1" s="2"><v>1</v></c><c r="D1" s="3"><v>2</v></c></row></sheetData></worksheet>',
 }).map(([key,value])=>[key,strToU8(value)])));
 const sheet=parsePublicWorkbook(styled)[0];
 assert.equal((sheet.cells.A1 as any).fontColor,undefined);
 assert.equal((sheet.cells.A1 as any).hasRichTextStyles,true);
 assert.equal((sheet.cells.A1 as any).richTextRuns[0].strike,true);
 assert.equal((sheet.cells.A1 as any).richTextRuns[0].fontColor,'#FF0000');
 assert.equal((sheet.cells.B1 as any).fillColor,'#00FF00');
 assert.equal((sheet.cells.B1 as any).hasRichTextStyles,true);
 assert.equal((sheet.cells.B1 as any).richTextRuns[0].bold,true);
 assert.match((sheet.cells.C1 as any).fillColor,/^#[0-9A-F]{6}$/);
 assert.notEqual((sheet.cells.C1 as any).fillColor,'#4F81BD');
 assert.equal((sheet.cells.D1 as any).fillColorUnresolved,true);
 assert.ok(sheet.limitations.some(l=>l.includes('Conditional formatting')));
});

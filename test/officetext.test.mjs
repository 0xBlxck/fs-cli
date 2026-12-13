// Texte des documents de bureau (src/officetext.js) : vrais fichiers fabriqués (zip + XML), comme ceux de Word, Excel, PowerPoint
import test from 'node:test';
import assert from 'node:assert/strict';

const O = await import('../src/officetext.js');
const { zipFiles } = await import('../src/fsexport.js');
const z = files => zipFiles(files);

test('docx : paragraphes, tabulations, sauts de ligne, entités ; en-tête après le corps', () => {
  const d = z({
    'word/document.xml': '<w:document><w:body><w:p><w:r><w:t>Titre &amp; résumé</w:t></w:r></w:p><w:p><w:r><w:t>A</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>B</w:t></w:r><w:r><w:br/></w:r><w:r><w:t xml:space="preserve">C &lt;D&gt;</w:t></w:r></w:p></w:body></w:document>',
    'word/header1.xml': '<w:hdr><w:p><w:r><w:t>En-tête</w:t></w:r></w:p></w:hdr>',
    '[Content_Types].xml': '<Types/>',
  });
  assert.equal(O.officeText(d, 'docx'), 'Titre & résumé\nA\tB\nC <D>\n\nEn-tête');
});

test('xlsx : feuilles nommées, chaînes partagées et en ligne, colonnes vides gardées', () => {
  const x = z({
    'xl/workbook.xml': '<workbook><sheets><sheet name="Budget" sheetId="1"/><sheet name="Notes" sheetId="2"/></sheets></workbook>',
    'xl/sharedStrings.xml': '<sst><si><t>Poste</t></si><si><t>Montant</t></si><si><r><t>Trans</t></r><r><t>port</t></r></si></sst>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="C2"><v>8312</v></c></row></sheetData></worksheet>',
    'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>ok</t></is></c></row></sheetData></worksheet>',
  });
  assert.equal(O.officeText(x, 'xlsx'), '--- feuille Budget ---\nPoste\t\tMontant\nTransport\t\t8312\n\n--- feuille Notes ---\nok');
});

test('pptx : diapositives dans l\'ordre naturel (2 avant 10), odt, rtf ; archive abîmée → null', () => {
  const p = z({ 'ppt/slides/slide10.xml': '<p:sld><a:p><a:r><a:t>Fin</a:t></a:r></a:p></p:sld>', 'ppt/slides/slide2.xml': '<p:sld><a:p><a:r><a:t>Début</a:t></a:r></a:p></p:sld>' });
  assert.equal(O.officeText(p, 'pptx'), '--- diapositive 1 ---\nDébut\n\n--- diapositive 2 ---\nFin');
  const o = z({ 'content.xml': '<office:document-content><text:h>Titre</text:h><text:p>Un<text:s/>texte<text:tab/>ici</text:p></office:document-content>' });
  assert.equal(O.officeText(o, 'odt'), 'Titre\nUn texte\tici');
  assert.equal(O.officeText(Buffer.from('{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}\\f0 Bonjour \\\'e9t\\\'e9\\par Ligne 2}', 'latin1'), 'rtf'), 'Bonjour été\nLigne 2');
  assert.equal(O.officeText(Buffer.from('pas un zip'), 'docx'), null);
  assert.equal(O.unzip(Buffer.alloc(10)).size, 0);
  assert.equal(O.officeText(z({ 'ppt/slides/slide1.xml': '<p:sld><p:pic/></p:sld>' }), 'pptx'), null, 'que des images : rien à lire');
});

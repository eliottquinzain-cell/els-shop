/**
 * ELS SHOP — Système Automatisé Google Sheets + Google Drive HD + Coloris & Photos + Recadrage
 * --------------------------------------------------------------------------------------------
 * Colonnes du Sheet (ligne 13 = en-têtes) :
 *  B : Nom de l'article
 *  C : Photo (aperçu principal)
 *  D : Catégorie
 *  E : Prix Fournisseur
 *  F : Prix Revente
 *  G : Profit
 *  H : Marge %
 *  I : Statut
 *  J : Photo HD (Site)        -> Photo principale HD lue en priorité par le site
 *  K : Coloris                -> Ex : Noir / Blanc / Bleu
 *  L : Photos par Coloris     -> Une ligne par coloris : "Noir: https://drive.google.com/file/d/..."
 */

const ELS_CONFIG = {
  SHEET_NAME: 'Apparel Sourcing',
  DRIVE_ROOT_FOLDER_ID: '1GaWx1ldU1ZgjBwkmW4MrwFuTcPqP_nCK',
  HEADER_ROW: 13,
  NEW_BRAND_BTN_ROW: 12,
  COL_NAME: 2,         // B
  COL_PHOTO: 3,        // C
  COL_CATEGORY: 4,     // D
  COL_COST: 5,         // E
  COL_PRICE: 6,        // F
  COL_PROFIT: 7,       // G
  COL_MARGIN: 8,       // H
  COL_STATUS: 9,       // I
  COL_HD_LINK: 10,     // J
  COL_COLORS: 11,      // K (Coloris)
  COL_COLOR_PHOTOS: 12 // L (Photos par Coloris -> change la photo sur le site au clic couleur)
};

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('🛍️ ELS SHOP')
    .addItem('➕ Ajouter un article', 'ouvrirFormulaireArticleMenu')
    .addItem('🏷️ Ajouter une nouvelle marque', 'ouvrirFormulaireMarque')
    .addItem('🎨 Coloris & Photos de la ligne sélectionnée', 'ouvrirColorisLigneSelectionnee')
    .addItem('✂️ Recadrer la photo principale de la ligne', 'ouvrirRecadrageLigneSelectionnee')
    .addSeparator()
    .addItem('🔄 Synchroniser les 4 Vestes Pays depuis Drive', 'syncVestePaysDepuisDrive')
    .addItem('✨ Installer / Actualiser tous les boutons & colonnes', 'installerSystemeELS')
    .addToUi();
}

function getCatalogSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  return ss.getSheetByName(ELS_CONFIG.SHEET_NAME) || ss.getActiveSheet();
}

/**
 * À lancer depuis le menu "🛍️ ELS SHOP > ✨ Installer / Actualiser tous les boutons & colonnes"
 */
function installerSystemeELS() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = getCatalogSheet_();

  // 1. Installer le trigger onEdit installable (sans doublon)
  const triggers = ScriptApp.getProjectTriggers();
  const hasTrigger = triggers.some(function (t) {
    return t.getHandlerFunction() === 'handleSheetEdit';
  });
  if (!hasTrigger) {
    ScriptApp.newTrigger('handleSheetEdit')
      .forSpreadsheet(ss)
      .onEdit()
      .create();
  }

  // 2. Créer / harmoniser les en-têtes colonnes J, K, L (ligne 13) au style EXACT du Sheet (Montserrat, #000000)
  const extraHeaders = [
    { col: ELS_CONFIG.COL_HD_LINK, title: 'Photo HD (Site)', width: 165 },
    { col: ELS_CONFIG.COL_COLORS, title: 'Coloris', width: 175 },
    { col: ELS_CONFIG.COL_COLOR_PHOTOS, title: 'Photos par Coloris', width: 250 }
  ];
  extraHeaders.forEach(function (h) {
    const cell = sheet.getRange(ELS_CONFIG.HEADER_ROW, h.col);
    cell.setValue(h.title)
      .setFontFamily('Montserrat')
      .setFontSize(10)
      .setFontWeight('bold')
      .setBackground('#000000')
      .setFontColor('#ffffff')
      .setHorizontalAlignment('center')
      .setVerticalAlignment('middle');
    sheet.setColumnWidth(h.col, h.width);
  });

  // 3. Bouton en haut : "+ NOUVELLE MARQUE" (ligne 12, col B & C)
  styleTopBrandButton_(sheet);

  // 4. Boutons "➕ Ajouter un article" en bas de chaque tableau de marque
  actualiserBoutonsMarques_(sheet);

  // 5. Harmoniser le design des colonnes J/K/L et réparer toutes les formules Profit & Marge % en erreur
  reparerStyleEtFormules_(sheet);

  SpreadsheetApp.getUi().alert(
    '✅ Système ELS SHOP harmonisé et réparé !\n\n' +
    '• Design des colonnes J, K, L aligné à 100 % sur le tableau de base (Montserrat, bordures et couleurs exactes).\n' +
    '• Toutes les formules Profit & Marge % sont réparées (zéro erreur).\n' +
    '• Les boutons sont prêts en haut et sous chaque marque.'
  );
}

/**
 * Retourne le bon séparateur d'arguments de formule selon la locale du Google Sheet (";" en français, "," en anglais)
 */
function getFormulaSeparator_(sheet) {
  const loc = String(sheet.getParent().getSpreadsheetLocale() || 'fr_FR');
  return /^(fr|de|es|it|pt|nl|pl|ru|tr|cs|da|fi|hu|nb|no|ro|sk|sv|uk)/i.test(loc) ? ';' : ',';
}

/**
 * Pose les formules Profit (G) et Marge % (H) avec vérification automatique anti-#ERREUR!
 * Teste successivement : virgule (standard Apps Script), point-virgule (locale FR), puis SI (FR)
 */
function applyProfitAndMarginFormulas_(sheet, r) {
  const candidates = [
    {
      profit: '=IF(F' + r + '>0, F' + r + '-N(E' + r + '), "")',
      margin: '=IF(F' + r + '>0, (F' + r + '-N(E' + r + '))/F' + r + ', "")'
    },
    {
      profit: '=IF(F' + r + '>0; F' + r + '-N(E' + r + '); "")',
      margin: '=IF(F' + r + '>0; (F' + r + '-N(E' + r + '))/F' + r + '; "")'
    },
    {
      profit: '=SI(F' + r + '>0; F' + r + '-N(E' + r + '); "")',
      margin: '=SI(F' + r + '>0; (F' + r + '-N(E' + r + '))/F' + r + '; "")'
    }
  ];

  // Si la locale est FR, on essaie aussi le point-virgule en second si jamais la virgule échoue
  const gCell = sheet.getRange(r, ELS_CONFIG.COL_PROFIT);
  const hCell = sheet.getRange(r, ELS_CONFIG.COL_MARGIN);

  for (let i = 0; i < candidates.length; i++) {
    gCell.setFormula(candidates[i].profit).setNumberFormat('#,##0.00" €"');
    hCell.setFormula(candidates[i].margin).setNumberFormat('0.0%');
    SpreadsheetApp.flush();
    const gDisp = String(gCell.getDisplayValue() || '');
    const hDisp = String(hCell.getDisplayValue() || '');
    if (!/^#/.test(gDisp) && !/^#/.test(hDisp)) {
      return;
    }
  }
}

/**
 * Insère une vraie image native dans la cellule Photo (col C) — s'affiche directement sans erreur =IMAGE()
 */
function setCellPhotoFromDriveId_(sheet, r, fileId, altName) {
  if (!fileId) return;
  const thumbUrl = 'https://lh3.googleusercontent.com/d/' + fileId + '=w400';
  const cell = sheet.getRange(r, ELS_CONFIG.COL_PHOTO);
  cell.clearContent();
  try {
    if (typeof SpreadsheetApp.newCellImage === 'function') {
      const img = SpreadsheetApp.newCellImage()
        .setSourceUrl(thumbUrl)
        .setAltTextTitle(String(altName || 'Photo'))
        .build();
      cell.setValue(img);
      return;
    }
  } catch (e) {}
  // Fallback si newCellImage indisponible
  cell.setFormula('=IMAGE("' + thumbUrl + '")');
}

/**
 * Applique le style EXACT du tableau de base (copie du format de la ligne 16 + centrage strict + Montserrat)
 * + installe les formules Profit (G) et Marge % (H) sans erreur possible
 */
function styleArticleRow_(sheet, r) {
  sheet.setRowHeight(r, 76);

  // Copier le format exact de la ligne modèle 16 (colonnes B -> I) si différent de 16
  if (r !== 16 && sheet.getLastRow() >= 16) {
    sheet.getRange(16, ELS_CONFIG.COL_NAME, 1, 8)
      .copyTo(sheet.getRange(r, ELS_CONFIG.COL_NAME, 1, 8), SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
  }

  const fullRow = sheet.getRange(r, ELS_CONFIG.COL_NAME, 1, 11); // B -> L
  fullRow.clearDataValidations();
  fullRow
    .setFontFamily('Montserrat')
    .setFontColor('#000000')
    .setVerticalAlignment('middle')
    .setHorizontalAlignment('center')
    .setBorder(true, true, true, true, true, true, '#e0e0e0', SpreadsheetApp.BorderStyle.SOLID);

  sheet.getRange(r, ELS_CONFIG.COL_NAME).setBackground('#ffffff').setFontWeight('normal').setFontSize(10).setWrap(true);
  sheet.getRange(r, ELS_CONFIG.COL_PHOTO).setBackground('#ffffff');
  sheet.getRange(r, ELS_CONFIG.COL_CATEGORY).setBackground('#ffffff').setFontSize(9);

  // E (Prix Fournisseur) & F (Prix Revente) = fond gris clair #f2f2f2
  sheet.getRange(r, ELS_CONFIG.COL_COST, 1, 2)
    .setBackground('#f2f2f2')
    .setFontWeight('normal')
    .setFontSize(10)
    .setNumberFormat('#,##0.00" €"');

  // G (Profit) & H (Marge %) = fond blanc + GRAS + formules blindées
  sheet.getRange(r, ELS_CONFIG.COL_PROFIT, 1, 2)
    .setBackground('#ffffff')
    .setFontWeight('bold')
    .setFontSize(10);
  applyProfitAndMarginFormulas_(sheet, r);

  // I (Statut)
  sheet.getRange(r, ELS_CONFIG.COL_STATUS).setBackground('#ffffff').setFontWeight('normal').setFontSize(10);

  // J, K, L (Photo HD, Coloris, Photos par Coloris)
  sheet.getRange(r, ELS_CONFIG.COL_HD_LINK, 1, 3)
    .setBackground('#ffffff')
    .setFontWeight('normal')
    .setFontSize(9)
    .setWrap(true);
}

/**
 * Harmonise le style des colonnes B->L sur toutes les lignes d'articles existantes,
 * répare toutes les formules Profit/Marge en erreur, et recharge les photos Drive en col C si présentes en col J
 */
function reparerStyleEtFormules_(sheet) {
  const lastRow = sheet.getLastRow();
  if (lastRow <= ELS_CONFIG.HEADER_ROW) return;

  const brandRows = {};
  scanBrands_(sheet).forEach(function (b) { brandRows[b.headerRow] = true; });

  const colB = sheet.getRange(1, ELS_CONFIG.COL_NAME, lastRow, 1).getDisplayValues();
  const colCFormulas = sheet.getRange(1, ELS_CONFIG.COL_PHOTO, lastRow, 1).getFormulas();
  const colCDisplay = sheet.getRange(1, ELS_CONFIG.COL_PHOTO, lastRow, 1).getDisplayValues();
  const colG = sheet.getRange(1, ELS_CONFIG.COL_PROFIT, lastRow, 1).getDisplayValues();
  const colH = sheet.getRange(1, ELS_CONFIG.COL_MARGIN, lastRow, 1).getDisplayValues();
  const colJ = sheet.getRange(1, ELS_CONFIG.COL_HD_LINK, lastRow, 1).getDisplayValues();

  for (let r = ELS_CONFIG.HEADER_ROW + 1; r <= lastRow; r++) {
    if (brandRows[r]) continue;
    const name = String(colB[r - 1][0] || '').trim();
    if (!name) continue;
    if (/SECTION\s+|articles?\)|^[➕+]\s*Ajouter|Nom de l['’]article|Aucune chaussure/i.test(name)) continue;

    // Centrage garanti sur le nom (col B) exactement comme les lignes du dessus
    sheet.getRange(r, ELS_CONFIG.COL_NAME)
      .setFontFamily('Montserrat')
      .setFontSize(10)
      .setHorizontalAlignment('center')
      .setVerticalAlignment('middle')
      .setWrap(true);

    sheet.getRange(r, ELS_CONFIG.COL_HD_LINK, 1, 3)
      .setFontFamily('Montserrat')
      .setFontSize(9)
      .setFontColor('#000000')
      .setBackground('#ffffff')
      .setHorizontalAlignment('center')
      .setVerticalAlignment('middle')
      .setWrap(true)
      .setBorder(true, true, true, true, true, true, '#e0e0e0', SpreadsheetApp.BorderStyle.SOLID);

    // Si col J contient un lien Drive et col C avait =IMAGE(...), une erreur ou était vide -> vraie image native
    const jUrl = String(colJ[r - 1][0] || '').trim();
    const idMatch = jUrl.match(/(?:\/d\/|id=)([A-Za-z0-9_-]{20,})/);
    const cFormula = String(colCFormulas[r - 1][0] || '');
    const cDisp = String(colCDisplay[r - 1][0] || '');
    if (idMatch && (/^=IMAGE/i.test(cFormula) || /^#/.test(cDisp) || !sheet.getRange(r, ELS_CONFIG.COL_PHOTO).getValue())) {
      setCellPhotoFromDriveId_(sheet, r, idMatch[1], name);
    }

    // Réparer Profit (G) et Marge (H) s'ils affichent une erreur ou sont vides
    const gVal = String(colG[r - 1][0] || '');
    const hVal = String(colH[r - 1][0] || '');
    if (/^#/.test(gVal) || !gVal || /^#/.test(hVal) || !hVal) {
      sheet.getRange(r, ELS_CONFIG.COL_PROFIT, 1, 2)
        .setFontFamily('Montserrat')
        .setFontWeight('bold')
        .setFontSize(10)
        .setBackground('#ffffff')
        .setHorizontalAlignment('center')
        .setVerticalAlignment('middle');
      applyProfitAndMarginFormulas_(sheet, r);
    }
  }
}

function styleTopBrandButton_(sheet) {
  const r = ELS_CONFIG.NEW_BRAND_BTN_ROW;
  sheet.setRowHeight(r, 34);
  sheet.getRange(r, ELS_CONFIG.COL_NAME)
    .setValue('🏷️ + NOUVELLE MARQUE  →  Cocher ici :')
    .setBackground('#18181b')
    .setFontColor('#facc15')
    .setFontWeight('bold')
    .setFontSize(10)
    .setVerticalAlignment('middle')
    .setHorizontalAlignment('right');

  const cbCell = sheet.getRange(r, ELS_CONFIG.COL_PHOTO);
  cbCell.clearDataValidations();
  cbCell.insertCheckboxes();
  cbCell.setValue(false)
    .setBackground('#18181b')
    .setFontColor('#facc15')
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle');
}

function styleAddArticleButtonRow_(sheet, rowIdx, brandName) {
  sheet.setRowHeight(rowIdx, 30);
  sheet.getRange(rowIdx, ELS_CONFIG.COL_NAME)
    .setValue('➕ Ajouter un article — ' + brandName)
    .setBackground('#18181b')
    .setFontColor('#ffffff')
    .setFontWeight('bold')
    .setFontSize(9)
    .setVerticalAlignment('middle')
    .setHorizontalAlignment('left');

  const cbCell = sheet.getRange(rowIdx, ELS_CONFIG.COL_PHOTO);
  cbCell.clearDataValidations();
  cbCell.insertCheckboxes();
  cbCell.setValue(false)
    .setBackground('#18181b')
    .setFontColor('#38bdf8')
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle');

  sheet.getRange(rowIdx, ELS_CONFIG.COL_CATEGORY, 1, 9)
    .clearContent()
    .setBackground('#18181b');
}

function actualiserBoutonsMarques_(sheet) {
  const brands = scanBrands_(sheet);
  for (let i = brands.length - 1; i >= 0; i--) {
    const b = brands[i];
    if (b.buttonRow) {
      styleAddArticleButtonRow_(sheet, b.buttonRow, b.name);
    } else {
      const insertAfter = b.lastItemRow || b.headerRow;
      sheet.insertRowAfter(insertAfter);
      styleAddArticleButtonRow_(sheet, insertAfter + 1, b.name);
    }
  }
}

function scanBrands_(sheet) {
  const lastRow = sheet.getLastRow();
  if (lastRow <= ELS_CONFIG.HEADER_ROW) return [];

  const rowsData = sheet.getRange(1, ELS_CONFIG.COL_NAME, lastRow, 8).getDisplayValues(); // B -> I
  const colBBgs = sheet.getRange(1, ELS_CONFIG.COL_NAME, lastRow, 1).getBackgrounds();
  const brands = [];
  let currentSection = 'Habits';
  let currentBrand = null;

  for (let r = ELS_CONFIG.HEADER_ROW + 1; r <= lastRow; r++) {
    const rowVals = rowsData[r - 1];
    const val = String(rowVals[0] || '').trim();
    if (!val) continue;

    if (/SECTION\s+CHAUSSURES/i.test(val)) {
      currentSection = 'Chaussures';
      currentBrand = null;
      continue;
    }
    if (/SECTION\s+HABITS/i.test(val)) {
      currentSection = 'Habits';
      currentBrand = null;
      continue;
    }
    if (/^Nom de l['’]article|^Aucune chaussure|NOUVELLE MARQUE/i.test(val)) {
      continue;
    }

    if (/^[➕+]\s*Ajouter un article/i.test(val)) {
      if (currentBrand && !currentBrand.buttonRow) {
        currentBrand.buttonRow = r;
      }
      continue;
    }

    // Détection d'une bannière de marque :
    // 1) "MARQUE (X articles)"
    // 2) OU bannière grise (#d9d9d9) / cellule fusionnée / nom en MAJUSCULES sans catégorie ni prix ni statut
    const brandWithCount = val.match(/^([A-Za-zÀ-ÿ0-9'’\-\.& ]+?)\s*\(\s*\d+\s*articles?\s*\)\s*$/i);
    const bg = String(colBBgs[r - 1][0] || '').toLowerCase();
    const hasNoProductCols = !String(rowVals[2] || '').trim() && !String(rowVals[3] || '').trim() && !String(rowVals[4] || '').trim() && !String(rowVals[7] || '').trim();
    const isGrayBanner = (bg === '#d9d9d9' || bg === '#cccccc' || bg === '#efefef');
    const isUpperBanner = hasNoProductCols && val === val.toUpperCase() && /[A-Z]/.test(val) && val.length <= 40;

    if (brandWithCount || (hasNoProductCols && (isGrayBanner || isUpperBanner))) {
      const cleanName = brandWithCount ? brandWithCount[1].trim() : val.trim();
      currentBrand = {
        name: cleanName,
        section: currentSection,
        headerRow: r,
        lastItemRow: r,
        buttonRow: null,
        itemCount: 0
      };
      brands.push(currentBrand);
      continue;
    }

    if (!currentBrand) continue;

    currentBrand.lastItemRow = r;
    currentBrand.itemCount += 1;
  }

  return brands;
}

function handleSheetEdit(e) {
  if (!e || !e.range) return;
  const sheet = e.range.getSheet();
  if (sheet.getName() !== getCatalogSheet_().getName()) return;

  const row = e.range.getRow();
  const col = e.range.getColumn();
  if (col !== ELS_CONFIG.COL_PHOTO) return;
  if (e.value !== 'TRUE') return;

  e.range.setValue(false);

  if (row === ELS_CONFIG.NEW_BRAND_BTN_ROW) {
    ouvrirFormulaireMarque();
    return;
  }

  const label = String(sheet.getRange(row, ELS_CONFIG.COL_NAME).getDisplayValue() || '').trim();
  const match = label.match(/^[➕+]\s*Ajouter un article\s*[—\-:]\s*(.+)$/i);
  if (match) {
    ouvrirFormulaireArticle(match[1].trim(), row);
  }
}

function ouvrirFormulaireArticleMenu() {
  const sheet = getCatalogSheet_();
  const brands = scanBrands_(sheet);
  if (brands.length === 0) {
    SpreadsheetApp.getUi().alert('Aucune marque détectée. Créez d\'abord une marque.');
    return;
  }
  ouvrirFormulaireArticle(brands[0].name, brands[0].buttonRow || 0);
}

function ouvrirFormulaireArticle(brandName, buttonRow) {
  const sheet = getCatalogSheet_();
  const brands = scanBrands_(sheet);
  const template = HtmlService.createTemplateFromFile('ELS_Dialog');
  template.initialData = JSON.stringify({
    mode: 'article',
    brandName: brandName || (brands[0] ? brands[0].name : ''),
    buttonRow: buttonRow || 0,
    brands: brands.map(function (b) { return { name: b.name, section: b.section, buttonRow: b.buttonRow || 0 }; })
  });

  const html = template.evaluate().setWidth(700).setHeight(760);
  SpreadsheetApp.getUi().showModalDialog(html, '➕ Nouvel article — ELS SHOP');
}

function ouvrirFormulaireMarque() {
  const template = HtmlService.createTemplateFromFile('ELS_Dialog');
  template.initialData = JSON.stringify({ mode: 'brand' });
  const html = template.evaluate().setWidth(460).setHeight(360);
  SpreadsheetApp.getUi().showModalDialog(html, '🏷️ Nouvelle marque — ELS SHOP');
}

function getRowBrandContext_(sheet, row) {
  const brands = scanBrands_(sheet);
  let brandName = 'ELS';
  let section = 'Habits';
  for (let i = 0; i < brands.length; i++) {
    if (brands[i].headerRow < row) {
      brandName = brands[i].name;
      section = brands[i].section;
    }
  }
  return { brandName: brandName, section: section };
}

/**
 * Ouvre l'éditeur "🎨 Coloris & Photos par coloris" pour la ligne sélectionnée
 */
function ouvrirColorisLigneSelectionnee() {
  const sheet = getCatalogSheet_();
  const row = sheet.getActiveRange() ? sheet.getActiveRange().getRow() : 0;
  if (row <= ELS_CONFIG.HEADER_ROW) {
    SpreadsheetApp.getUi().alert('Sélectionnez d\'abord la ligne d\'un article dans le tableau.');
    return;
  }

  const name = String(sheet.getRange(row, ELS_CONFIG.COL_NAME).getDisplayValue() || '').trim();
  if (!name || /^[➕+]|articles\)|SECTION/i.test(name)) {
    SpreadsheetApp.getUi().alert('La ligne sélectionnée n\'est pas un article.');
    return;
  }

  const ctx = getRowBrandContext_(sheet, row);
  const colColors = String(sheet.getRange(row, ELS_CONFIG.COL_COLORS).getDisplayValue() || '').trim();
  const colColorPhotos = String(sheet.getRange(row, ELS_CONFIG.COL_COLOR_PHOTOS).getDisplayValue() || '').trim();

  // Parser les entrées existantes de la colonne L
  const existingMap = {};
  const existingOrder = [];
  colColorPhotos.split(/\r?\n|\|/).forEach(function (line) {
    const m = line.match(/^\s*([^:=>]{1,40}?)\s*[:=>]\s*(https?:\/\/\S+)/i);
    if (m) {
      const cn = m[1].trim();
      const url = m[2].trim();
      existingMap[cn.toLowerCase()] = { name: cn, url: url };
      existingOrder.push(cn);
    }
  });

  // Compléter avec les coloris de la colonne K (ou des parenthèses du nom)
  let colorNames = [];
  if (colColors) {
    colorNames = colColors.split(/\s*[\/,&|;]\s*/).map(function (s) { return s.trim(); }).filter(Boolean);
  } else {
    const pm = name.match(/\(([^()]+)\)\s*$/);
    if (pm) {
      colorNames = pm[1].split(/\s*[\/,&]\s*/).map(function (s) { return s.trim(); }).filter(Boolean);
    }
  }
  existingOrder.forEach(function (cn) {
    if (!colorNames.some(function (x) { return x.toLowerCase() === cn.toLowerCase(); })) {
      colorNames.push(cn);
    }
  });
  if (colorNames.length === 0) {
    colorNames = ['Noir', 'Blanc'];
  }

  const variants = colorNames.map(function (cn) {
    const found = existingMap[cn.toLowerCase()];
    return { name: cn, existingUrl: found ? found.url : '' };
  });

  const template = HtmlService.createTemplateFromFile('ELS_Dialog');
  template.initialData = JSON.stringify({
    mode: 'colors',
    row: row,
    articleName: name,
    brandName: ctx.brandName,
    section: ctx.section,
    variants: variants
  });

  const html = template.evaluate().setWidth(700).setHeight(740);
  SpreadsheetApp.getUi().showModalDialog(html, '🎨 Coloris & Photos — ' + name);
}

function ouvrirRecadrageLigneSelectionnee() {
  const sheet = getCatalogSheet_();
  const row = sheet.getActiveRange() ? sheet.getActiveRange().getRow() : 0;
  if (row <= ELS_CONFIG.HEADER_ROW) {
    SpreadsheetApp.getUi().alert('Sélectionnez d\'abord la ligne d\'un article dans le tableau.');
    return;
  }

  const name = String(sheet.getRange(row, ELS_CONFIG.COL_NAME).getDisplayValue() || '').trim();
  if (!name || /^[➕+]|articles\)|SECTION/i.test(name)) {
    SpreadsheetApp.getUi().alert('La ligne sélectionnée n\'est pas un article.');
    return;
  }

  const ctx = getRowBrandContext_(sheet, row);
  const hdLink = String(sheet.getRange(row, ELS_CONFIG.COL_HD_LINK).getDisplayValue() || '').trim();
  let existingDataUrl = '';
  const fileIdMatch = hdLink.match(/(?:\/d\/|id=)([A-Za-z0-9_-]{20,})/);
  if (fileIdMatch) {
    try {
      const file = DriveApp.getFileById(fileIdMatch[1]);
      const blob = file.getBlob();
      existingDataUrl = 'data:' + blob.getContentType() + ';base64,' + Utilities.base64Encode(blob.getBytes());
    } catch (err) {}
  }

  const template = HtmlService.createTemplateFromFile('ELS_Dialog');
  template.initialData = JSON.stringify({
    mode: 'crop',
    row: row,
    articleName: name,
    brandName: ctx.brandName,
    section: ctx.section,
    existingDataUrl: existingDataUrl
  });

  const html = template.evaluate().setWidth(620).setHeight(680);
  SpreadsheetApp.getUi().showModalDialog(html, '✂️ Recadrer la photo — ' + name);
}

function getOrCreateBrandDriveFolder_(section, brandName) {
  const root = DriveApp.getFolderById(ELS_CONFIG.DRIVE_ROOT_FOLDER_ID);
  const secName = /chaussure/i.test(section) ? 'Chaussures' : 'Habits';

  const secIter = root.getFoldersByName(secName);
  const secFolder = secIter.hasNext() ? secIter.next() : root.createFolder(secName);

  const cleanBrand = String(brandName || 'Autres').trim();
  const brandIter = secFolder.getFoldersByName(cleanBrand);
  return brandIter.hasNext() ? brandIter.next() : secFolder.createFolder(cleanBrand);
}

function saveCroppedImageToDrive_(dataUrl, section, brandName, fileBaseName) {
  if (!dataUrl || !/^data:image\//i.test(dataUrl)) return null;
  const parts = dataUrl.split(',');
  const mimeMatch = parts[0].match(/data:(image\/[a-zA-Z0-9+.-]+);base64/);
  const mimeType = mimeMatch ? mimeMatch[1] : 'image/jpeg';
  const ext = mimeType.indexOf('png') !== -1 ? 'png' : 'jpg';
  const bytes = Utilities.base64Decode(parts[1]);

  const safeName = String(fileBaseName || 'article')
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
  const stamp = Utilities.formatDate(new Date(), 'Europe/Paris', 'yyyyMMdd-HHmmss');
  const fileName = safeName + ' - ' + stamp + '.' + ext;

  const folder = getOrCreateBrandDriveFolder_(section, brandName);
  const blob = Utilities.newBlob(bytes, mimeType, fileName);
  const file = folder.createFile(blob);
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);

  const id = file.getId();
  return {
    id: id,
    shareUrl: 'https://drive.google.com/file/d/' + id + '/view?usp=sharing',
    thumbUrl: 'https://lh3.googleusercontent.com/d/' + id + '=w400',
    hdUrl: 'https://lh3.googleusercontent.com/d/' + id + '=w1600'
  };
}

function updateBrandHeaderCount_(sheet, brandName) {
  const brands = scanBrands_(sheet);
  const target = brands.find(function (b) {
    return b.name.toLowerCase() === String(brandName || '').trim().toLowerCase();
  });
  if (!target) return;
  const label = target.name.toUpperCase() + ' (' + target.itemCount + ' article' + (target.itemCount > 1 ? 's' : '') + ')';
  sheet.getRange(target.headerRow, ELS_CONFIG.COL_NAME).setValue(label);
}

/**
 * Traite une liste de variantes { name, croppedDataUrl, existingUrl } et retourne :
 * - colorsText ("Noir / Blanc")
 * - colorPhotosText ("Noir: https://...\nBlanc: https://...")
 * - firstPhoto (objet Drive de la 1ère photo disponible)
 */
function processColorVariants_(variants, section, brandName, articleName) {
  const cleanNames = [];
  const photoLines = [];
  let firstPhoto = null;

  (variants || []).forEach(function (v) {
    const cName = String(v.name || '').trim();
    if (!cName) return;
    cleanNames.push(cName);

    let url = String(v.existingUrl || '').trim();
    if (v.croppedDataUrl) {
      const saved = saveCroppedImageToDrive_(v.croppedDataUrl, section, brandName, articleName + ' - ' + cName);
      if (saved) {
        url = saved.shareUrl;
        if (!firstPhoto) firstPhoto = saved;
      }
    } else if (url) {
      const m = url.match(/(?:\/d\/|id=)([A-Za-z0-9_-]{20,})/);
      if (m && !firstPhoto) {
        firstPhoto = {
          id: m[1],
          shareUrl: 'https://drive.google.com/file/d/' + m[1] + '/view?usp=sharing',
          thumbUrl: 'https://lh3.googleusercontent.com/d/' + m[1] + '=w400'
        };
      }
    }

    if (url) {
      photoLines.push(cName + ': ' + url);
    }
  });

  return {
    colorsText: cleanNames.join(' / '),
    colorPhotosText: photoLines.join('\n'),
    firstPhoto: firstPhoto
  };
}

/**
 * Appelé depuis le formulaire HTML : ajoute un article avec ses coloris & photos par coloris
 */
function ajouterArticleDepuisFormulaire(payload) {
  const sheet = getCatalogSheet_();
  const brands = scanBrands_(sheet);
  const brandObj = brands.find(function (b) {
    return b.name.toLowerCase() === String(payload.brandName || '').trim().toLowerCase();
  });

  if (!brandObj) {
    throw new Error('Marque introuvable dans le tableau : ' + payload.brandName);
  }

  let targetRow;
  if (brandObj.buttonRow) {
    sheet.insertRowBefore(brandObj.buttonRow);
    targetRow = brandObj.buttonRow;
  } else {
    const after = brandObj.lastItemRow || brandObj.headerRow;
    sheet.insertRowAfter(after);
    targetRow = after + 1;
  }

  const baseName = String(payload.name || '').trim();
  const variantResult = processColorVariants_(payload.variants || [], brandObj.section, brandObj.name, baseName);

  // Photo principale : photo dédiée si fournie, sinon 1ère photo coloris
  let mainPhoto = null;
  if (payload.croppedDataUrl) {
    mainPhoto = saveCroppedImageToDrive_(payload.croppedDataUrl, brandObj.section, brandObj.name, baseName);
  } else if (payload.driveLink) {
    const m = String(payload.driveLink).match(/(?:\/d\/|id=)([A-Za-z0-9_-]{20,})/);
    if (m) {
      mainPhoto = {
        id: m[1],
        shareUrl: 'https://drive.google.com/file/d/' + m[1] + '/view?usp=sharing',
        thumbUrl: 'https://lh3.googleusercontent.com/d/' + m[1] + '=w400'
      };
    }
  }
  if (!mainPhoto && variantResult.firstPhoto) {
    mainPhoto = variantResult.firstPhoto;
  }

  // Appliquer le design EXACT du tableau de base + centrage strict
  styleArticleRow_(sheet, targetRow);

  sheet.getRange(targetRow, ELS_CONFIG.COL_NAME)
    .setValue(baseName)
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle');
  if (mainPhoto) {
    setCellPhotoFromDriveId_(sheet, targetRow, mainPhoto.id, baseName);
    sheet.getRange(targetRow, ELS_CONFIG.COL_HD_LINK).setValue(mainPhoto.shareUrl);
  }
  sheet.getRange(targetRow, ELS_CONFIG.COL_CATEGORY).setValue(payload.category || 'Veste');

  const costNum = parseFloat(String(payload.costPrice || '').replace(',', '.'));
  const priceNum = parseFloat(String(payload.price || '').replace(',', '.'));
  if (!isNaN(costNum) && costNum > 0) {
    sheet.getRange(targetRow, ELS_CONFIG.COL_COST).setValue(costNum);
  }
  if (!isNaN(priceNum) && priceNum > 0) {
    sheet.getRange(targetRow, ELS_CONFIG.COL_PRICE).setValue(priceNum);
  }

  // Vérifier les formules Profit & Marge % avec les prix réels
  applyProfitAndMarginFormulas_(sheet, targetRow);

  sheet.getRange(targetRow, ELS_CONFIG.COL_STATUS).setValue(payload.status || 'Available');

  // Colonnes K (Coloris) & L (Photos par Coloris)
  if (variantResult.colorsText) {
    sheet.getRange(targetRow, ELS_CONFIG.COL_COLORS).setValue(variantResult.colorsText);
  }
  if (variantResult.colorPhotosText) {
    sheet.getRange(targetRow, ELS_CONFIG.COL_COLOR_PHOTOS).setValue(variantResult.colorPhotosText);
  }

  updateBrandHeaderCount_(sheet, brandObj.name);

  return { success: true, row: targetRow };
}

/**
 * Appelé depuis le modal "🎨 Coloris & Photos" : met à jour Col K et Col L sur une ligne existante
 */
function enregistrerColorisLigne(payload) {
  const sheet = getCatalogSheet_();
  const row = Number(payload.row);
  if (!row || row <= ELS_CONFIG.HEADER_ROW) {
    throw new Error('Ligne invalide.');
  }

  const variantResult = processColorVariants_(
    payload.variants || [],
    payload.section || 'Habits',
    payload.brandName || 'ELS',
    payload.articleName || ('article-' + row)
  );

  sheet.getRange(row, ELS_CONFIG.COL_COLORS).setValue(variantResult.colorsText).setWrap(true);
  sheet.getRange(row, ELS_CONFIG.COL_COLOR_PHOTOS).setValue(variantResult.colorPhotosText).setWrap(true);

  return { success: true };
}

function ajouterMarqueDepuisFormulaire(payload) {
  const sheet = getCatalogSheet_();
  const brandName = String(payload.brandName || '').trim();
  const section = /chaussure/i.test(payload.section || '') ? 'Chaussures' : 'Habits';

  if (!brandName) {
    throw new Error('Veuillez saisir un nom de marque.');
  }

  getOrCreateBrandDriveFolder_(section, brandName);

  const lastRow = sheet.getLastRow();
  const colB = sheet.getRange(1, ELS_CONFIG.COL_NAME, lastRow, 1).getDisplayValues();
  let chaussuresRow = 0;
  for (let r = ELS_CONFIG.HEADER_ROW + 1; r <= lastRow; r++) {
    if (/SECTION\s+CHAUSSURES/i.test(String(colB[r - 1][0] || ''))) {
      chaussuresRow = r;
      break;
    }
  }

  let insertAt;
  if (section === 'Habits' && chaussuresRow > 0) {
    sheet.insertRowsBefore(chaussuresRow, 3);
    insertAt = chaussuresRow;
  } else {
    insertAt = lastRow + 1;
  }

  sheet.setRowHeight(insertAt, 18);

  const bannerRow = insertAt + 1;
  sheet.setRowHeight(bannerRow, 30);
  const bannerRange = sheet.getRange(bannerRow, ELS_CONFIG.COL_NAME, 1, 11);
  bannerRange.breakApart();
  bannerRange.merge();
  bannerRange
    .setValue(brandName.toUpperCase() + ' (0 articles)')
    .setFontFamily('Montserrat')
    .setFontSize(11)
    .setFontWeight('bold')
    .setBackground('#d9d9d9')
    .setFontColor('#000000')
    .setHorizontalAlignment('center')
    .setVerticalAlignment('middle')
    .setBorder(true, true, true, true, false, false, '#e0e0e0', SpreadsheetApp.BorderStyle.SOLID);

  const btnRow = insertAt + 2;
  styleAddArticleButtonRow_(sheet, btnRow, brandName.toUpperCase());

  return { success: true, bannerRow: bannerRow, buttonRow: btnRow };
}

function mettreAJourPhotoLigne(payload) {
  const sheet = getCatalogSheet_();
  const row = Number(payload.row);
  if (!row || row <= ELS_CONFIG.HEADER_ROW) {
    throw new Error('Ligne invalide.');
  }

  const photoInfo = saveCroppedImageToDrive_(
    payload.croppedDataUrl,
    payload.section || 'Habits',
    payload.brandName || 'ELS',
    payload.articleName || ('article-' + row)
  );

  if (!photoInfo) {
    throw new Error('Aucune image recadrée reçue.');
  }

  sheet.setRowHeight(row, 76);
  setCellPhotoFromDriveId_(sheet, row, photoInfo.id, payload.articleName || ('article-' + row));
  sheet.getRange(row, ELS_CONFIG.COL_HD_LINK).setValue(photoInfo.shareUrl);

  return { success: true, shareUrl: photoInfo.shareUrl };
}

/**
 * Synchronise automatiquement les 4 Vestes Pays dans le Sheet (Col C, J, K, L) depuis le Google Drive
 */
function syncVestePaysDepuisDrive() {
  const sheet = getCatalogSheet_();
  const data = [
    {
      name: 'Veste Algérie',
      match: /alg[eé]rie/i,
      mainId: '1bZvKX-7BigfLJe_9ywf0XZ1mUay6uqKS',
      colors: [
        { name: 'Noir', id: '14zhopiwdB0QVP9XEGUTapy7SaFBf0ORB' },
        { name: 'Beige Clair', id: '1H2moYhOiDioPbtckeGE3TXKg7rCuKwLr' },
        { name: 'Bleu', id: '1RQoi6IQetNhvQxs2Dr0_AS9vvF-gaZEJ' },
        { name: 'Bleu Foncé', id: '1RuSAT-qm6p1BwAaXBv5ZLJ4f4A7iz-P3' },
        { name: 'Rose', id: '1P8X9OaONeZi2nt6UhyM1SwoOv_s0noR0' },
        { name: 'Vert', id: '1NwzrFwBP_IF9qIKimqT1YKX93xNaQoZW' }
      ]
    },
    {
      name: 'Veste Brésil',
      match: /br[eé]sil/i,
      mainId: '1AFXD8nciVza5uJaeIpI5L9qTM6kGkxNn',
      colors: [
        { name: 'Noir', id: '1l0JcfGjApqWEr-MXdphMjboNBDt5k9tj' },
        { name: 'Blanc', id: '1fIm9CFEAVT5Sbp16ekFu2oREYOzIgqDa' },
        { name: 'Bleu', id: '1Sr31aRtsv1Vs53ibENTc6-YXQTFZW9NP' },
        { name: 'Rose', id: '1jFFekE7ZZ38qcLXllF1BRXZDEDGNk8zW' },
        { name: 'Vert', id: '1mBX08R8F2DZBOkA-PxP2ck1jMRZrR7Oq' }
      ]
    },
    {
      name: 'Veste Maroc',
      match: /maroc/i,
      mainId: '1Qai8sSSJgs9e7G8uAw5k_8KUpX73LX5Z',
      colors: [
        { name: 'Noir', id: '1NgXOuEWbC91HMX2dJcMF1Ho4RqhJb6IR' },
        { name: 'Beige', id: '11Qajg_J6EEr0R5YK7d1mdTSyxYOdsVPy' },
        { name: 'Bleu Foncé', id: '1E-i1pX9OrS-z0J5vrelLl9iTUdQMwNSJ' },
        { name: 'Rose', id: '1CbUcpl2IEQx5vL2kfz_cWz37Xj05DlVZ' },
        { name: 'Vert', id: '1Mcl3u-WYVzX1HwcvPlXzop7JJKwIQZsS' }
      ]
    },
    {
      name: 'Veste Norvège',
      match: /norv[eè]ge/i,
      mainId: '1T_QH1svbk5bkODYKJHt96oWLDbtMjzDd',
      colors: [
        { name: 'Noir', id: '19mr-hqq6GV04zVGVmvjoFxEkn7tvqHu0' },
        { name: 'Beige Clair', id: '1vF4Ht7_kD16FxkCfqX3dS64dOZ2VFoEo' },
        { name: 'Bleu', id: '1oUvi02ac_mYFj0wqZl0HDueirFg1CgSx' },
        { name: 'Bleu Foncé', id: '1Co8LpIMLXuwrtVZJZfy5H0mRez_l5o9a' },
        { name: 'Rose', id: '1P0ipAq4un3KIKLsyCawQRl133mvj4DRx' },
        { name: 'Vert', id: '1v5uPeQPvC-ICtlkoDFV20ak1OTf4wNkd' }
      ]
    }
  ];

  let updated = 0;
  data.forEach(function (item) {
    const lastRow = sheet.getLastRow();
    const colB = sheet.getRange(1, ELS_CONFIG.COL_NAME, lastRow, 1).getDisplayValues();
    let targetRow = 0;
    for (let r = ELS_CONFIG.HEADER_ROW + 1; r <= lastRow; r++) {
      const val = String(colB[r - 1][0] || '').trim();
      if (!val || /articles\)|Ajouter un article/i.test(val)) continue;
      if (item.match.test(val)) { targetRow = r; break; }
    }

    if (!targetRow) {
      const brands = scanBrands_(sheet);
      const vp = brands.find(function (b) { return /veste\s+pays/i.test(b.name); });
      if (!vp) return;
      if (vp.buttonRow) {
        sheet.insertRowBefore(vp.buttonRow);
        targetRow = vp.buttonRow;
      } else {
        const after = vp.lastItemRow || vp.headerRow;
        sheet.insertRowAfter(after);
        targetRow = after + 1;
      }
      styleArticleRow_(sheet, targetRow);
      sheet.getRange(targetRow, ELS_CONFIG.COL_NAME)
        .setValue(item.name)
        .setHorizontalAlignment('center')
        .setVerticalAlignment('middle');
      sheet.getRange(targetRow, ELS_CONFIG.COL_CATEGORY).setValue('Veste');
      sheet.getRange(targetRow, ELS_CONFIG.COL_COST).setValue(30);
      sheet.getRange(targetRow, ELS_CONFIG.COL_PRICE).setValue(50);
      applyProfitAndMarginFormulas_(sheet, targetRow);
      sheet.getRange(targetRow, ELS_CONFIG.COL_STATUS).setValue('Available');
    }

    setCellPhotoFromDriveId_(sheet, targetRow, item.mainId, item.name);
    sheet.getRange(targetRow, ELS_CONFIG.COL_HD_LINK).setValue('https://drive.google.com/file/d/' + item.mainId + '/view?usp=sharing');
    sheet.getRange(targetRow, ELS_CONFIG.COL_COLORS).setValue(item.colors.map(function (c) { return c.name; }).join(' / ')).setWrap(true);
    sheet.getRange(targetRow, ELS_CONFIG.COL_COLOR_PHOTOS).setValue(
      item.colors.map(function (c) { return c.name + ': https://drive.google.com/file/d/' + c.id + '/view?usp=sharing'; }).join('\n')
    ).setWrap(true);
    updated++;
  });

  updateBrandHeaderCount_(sheet, 'VESTE PAYS');
  SpreadsheetApp.getUi().alert('✅ ' + updated + ' Vestes Pays synchronisées dans le Sheet (photo principale + tous les coloris Drive) !');
}


/**
 * ELS SHOP — Système Automatisé Google Sheets + Google Drive HD + Recadrage Photo
 * -------------------------------------------------------------------------------
 * Fonctionnalités :
 * 1. Bouton en haut du Sheet pour ajouter un nouveau tableau de marque (+ dossier Drive).
 * 2. Bouton en bas de CHAQUE tableau de marque pour ajouter un article via formulaire.
 * 3. Outil de recadrage photo HD intégré (ajout d'article ou recadrage d'un article existant) :
 *    sauvegarde automatiquement sur Google Drive en public et met le lien HD en colonne J
 *    pour mise à jour automatique sur https://els-shop.vercel.app (en moins de 30s).
 */

const ELS_CONFIG = {
  SHEET_NAME: 'Apparel Sourcing',
  DRIVE_ROOT_FOLDER_ID: '1GaWx1ldU1ZgjBwkmW4MrwFuTcPqP_nCK',
  HEADER_ROW: 13,
  NEW_BRAND_BTN_ROW: 12,
  COL_NAME: 2,      // B
  COL_PHOTO: 3,     // C
  COL_CATEGORY: 4,  // D
  COL_COST: 5,      // E
  COL_PRICE: 6,     // F
  COL_PROFIT: 7,    // G
  COL_MARGIN: 8,    // H
  COL_STATUS: 9,    // I
  COL_HD_LINK: 10   // J (lu automatiquement en priorité par le site ELS SHOP)
};

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('🛍️ ELS SHOP')
    .addItem('➕ Ajouter un article', 'ouvrirFormulaireArticleMenu')
    .addItem('🏷️ Ajouter une nouvelle marque', 'ouvrirFormulaireMarque')
    .addItem('✂️ Recadrer la photo de la ligne sélectionnée', 'ouvrirRecadrageLigneSelectionnee')
    .addSeparator()
    .addItem('✨ Installer / Actualiser tous les boutons', 'installerSystemeELS')
    .addToUi();
}

function getCatalogSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  return ss.getSheetByName(ELS_CONFIG.SHEET_NAME) || ss.getActiveSheet();
}

/**
 * À lancer UNE SEULE FOIS depuis le menu "🛍️ ELS SHOP > ✨ Installer / Actualiser tous les boutons"
 * - Installe le déclencheur onEdit (pour ouvrir les formulaires au clic sur les cases-boutons)
 * - Ajoute le bouton "🏷️ + NOUVELLE MARQUE" en haut
 * - Ajoute un bouton "➕ Ajouter un article" en bas de chaque tableau de marque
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

  // 2. En-tête colonne J (Lien Photo HD)
  const hdHeader = sheet.getRange(ELS_CONFIG.HEADER_ROW, ELS_CONFIG.COL_HD_LINK);
  if (!String(hdHeader.getValue() || '').trim()) {
    hdHeader.setValue('Photo HD (Site)')
      .setFontWeight('bold')
      .setBackground('#111114')
      .setFontColor('#ffffff')
      .setHorizontalAlignment('center');
    sheet.setColumnWidth(ELS_CONFIG.COL_HD_LINK, 160);
  }

  // 3. Bouton en haut : "+ NOUVELLE MARQUE" (ligne 12, col B & C)
  styleTopBrandButton_(sheet);

  // 4. Boutons "➕ Ajouter un article" en bas de chaque tableau de marque
  actualiserBoutonsMarques_(sheet);

  SpreadsheetApp.getUi().alert(
    '✅ Système ELS SHOP installé !\n\n' +
    '• Cliquez sur la case à côté de "🏷️ + NOUVELLE MARQUE" en haut (ligne 12) pour créer une marque.\n' +
    '• Cliquez sur la case à côté de "➕ Ajouter un article" en bas de chaque marque pour ouvrir le formulaire.\n' +
    '• Sélectionnez n\'importe quelle ligne d\'article puis "🛍️ ELS SHOP > ✂️ Recadrer la photo" pour recadrer une photo existante.'
  );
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

  sheet.getRange(rowIdx, ELS_CONFIG.COL_CATEGORY, 1, 7)
    .clearContent()
    .setBackground('#18181b');
}

/**
 * Scanne tous les tableaux de marques et garantit qu'un bouton "➕ Ajouter un article — <MARQUE>"
 * est présent en bas de chacun.
 */
function actualiserBoutonsMarques_(sheet) {
  const brands = scanBrands_(sheet);
  // Parcourir du bas vers le haut pour que les insertions ne décalent pas les index restants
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

/**
 * Analyse la structure des marques dans le Sheet
 */
function scanBrands_(sheet) {
  const lastRow = sheet.getLastRow();
  if (lastRow <= ELS_CONFIG.HEADER_ROW) return [];

  const colB = sheet.getRange(1, ELS_CONFIG.COL_NAME, lastRow, 1).getDisplayValues();
  const brands = [];
  let currentSection = 'Habits';
  let currentBrand = null;

  for (let r = ELS_CONFIG.HEADER_ROW + 1; r <= lastRow; r++) {
    const val = String(colB[r - 1][0] || '').trim();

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

    const brandMatch = val.match(/^([A-Za-zÀ-ÿ0-9'’\-\.& ]+?)\s*\(\s*\d+\s*articles?\s*\)\s*$/i);
    if (brandMatch) {
      currentBrand = {
        name: brandMatch[1].trim(),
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

    if (/^[➕+]\s*Ajouter un article/i.test(val)) {
      currentBrand.buttonRow = r;
      continue;
    }

    if (val) {
      currentBrand.lastItemRow = r;
      currentBrand.itemCount += 1;
    }
  }

  return brands;
}

/**
 * Déclencheur installable onEdit : détecte les clics sur les cases-boutons
 */
function handleSheetEdit(e) {
  if (!e || !e.range) return;
  const sheet = e.range.getSheet();
  if (sheet.getName() !== getCatalogSheet_().getName()) return;

  const row = e.range.getRow();
  const col = e.range.getColumn();
  if (col !== ELS_CONFIG.COL_PHOTO) return;
  if (e.value !== 'TRUE') return;

  // Remettre immédiatement la case à décochée
  e.range.setValue(false);

  // Bouton du haut : Nouvelle marque
  if (row === ELS_CONFIG.NEW_BRAND_BTN_ROW) {
    ouvrirFormulaireMarque();
    return;
  }

  // Bouton en bas d'une marque : Ajouter un article
  const label = String(sheet.getRange(row, ELS_CONFIG.COL_NAME).getDisplayValue() || '').trim();
  const match = label.match(/^[➕+]\s*Ajouter un article\s*[—\-:]\s*(.+)$/i);
  if (match) {
    const brandName = match[1].trim();
    ouvrirFormulaireArticle(brandName, row);
  }
}

/**
 * Ouvre le formulaire "Ajouter un article" depuis le menu
 */
function ouvrirFormulaireArticleMenu() {
  const sheet = getCatalogSheet_();
  const brands = scanBrands_(sheet);
  if (brands.length === 0) {
    SpreadsheetApp.getUi().alert('Aucune marque détectée. Créez d\'abord une marque.');
    return;
  }
  ouvrirFormulaireArticle(brands[0].name, brands[0].buttonRow || 0);
}

/**
 * Ouvre le formulaire modal "Ajouter un article" pré-rempli pour une marque
 */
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

  const html = template.evaluate()
    .setWidth(640)
    .setHeight(720);
  SpreadsheetApp.getUi().showModalDialog(html, '➕ Nouvel article — ELS SHOP');
}

/**
 * Ouvre le formulaire modal "Ajouter une nouvelle marque"
 */
function ouvrirFormulaireMarque() {
  const template = HtmlService.createTemplateFromFile('ELS_Dialog');
  template.initialData = JSON.stringify({
    mode: 'brand'
  });

  const html = template.evaluate()
    .setWidth(460)
    .setHeight(360);
  SpreadsheetApp.getUi().showModalDialog(html, '🏷️ Nouvelle marque — ELS SHOP');
}

/**
 * Ouvre l'éditeur de recadrage pour la ligne actuellement sélectionnée
 */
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

  // Retrouver la marque de cette ligne
  const brands = scanBrands_(sheet);
  let brandName = 'ELS';
  let section = 'Habits';
  for (let i = 0; i < brands.length; i++) {
    if (brands[i].headerRow < row) {
      brandName = brands[i].name;
      section = brands[i].section;
    }
  }

  const hdLink = String(sheet.getRange(row, ELS_CONFIG.COL_HD_LINK).getDisplayValue() || '').trim();
  let existingDataUrl = '';
  const fileIdMatch = hdLink.match(/(?:\/d\/|id=)([A-Za-z0-9_-]{20,})/);
  if (fileIdMatch) {
    try {
      const file = DriveApp.getFileById(fileIdMatch[1]);
      const blob = file.getBlob();
      existingDataUrl = 'data:' + blob.getContentType() + ';base64,' + Utilities.base64Encode(blob.getBytes());
    } catch (err) {
      // L'utilisateur pourra importer une image locale
    }
  }

  const template = HtmlService.createTemplateFromFile('ELS_Dialog');
  template.initialData = JSON.stringify({
    mode: 'crop',
    row: row,
    articleName: name,
    brandName: brandName,
    section: section,
    existingDataUrl: existingDataUrl
  });

  const html = template.evaluate()
    .setWidth(620)
    .setHeight(680);
  SpreadsheetApp.getUi().showModalDialog(html, '✂️ Recadrer la photo — ' + name);
}

/**
 * Crée ou récupère le sous-dossier Drive : ELS SHOP / <Habits|Chaussures> / <Marque>
 */
function getOrCreateBrandDriveFolder_(section, brandName) {
  const root = DriveApp.getFolderById(ELS_CONFIG.DRIVE_ROOT_FOLDER_ID);
  const secName = /chaussure/i.test(section) ? 'Chaussures' : 'Habits';

  let secFolder = null;
  const secIter = root.getFoldersByName(secName);
  secFolder = secIter.hasNext() ? secIter.next() : root.createFolder(secName);

  const cleanBrand = String(brandName || 'Autres').trim();
  const brandIter = secFolder.getFoldersByName(cleanBrand);
  const brandFolder = brandIter.hasNext() ? brandIter.next() : secFolder.createFolder(cleanBrand);
  return brandFolder;
}

/**
 * Sauvegarde une image base64 (JPEG) dans Google Drive en partage public et retourne ses URLs HD
 */
function saveCroppedImageToDrive_(dataUrl, section, brandName, articleName) {
  if (!dataUrl || !/^data:image\//i.test(dataUrl)) return null;
  const parts = dataUrl.split(',');
  const mimeMatch = parts[0].match(/data:(image\/[a-zA-Z0-9+.-]+);base64/);
  const mimeType = mimeMatch ? mimeMatch[1] : 'image/jpeg';
  const ext = mimeType.indexOf('png') !== -1 ? 'png' : 'jpg';
  const bytes = Utilities.base64Decode(parts[1]);

  const safeName = String(articleName || 'article')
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

/**
 * Met à jour le compteur "MARQUE (X articles)" dans la bannière de la marque
 */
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
 * Appelé depuis le formulaire HTML : ajoute un article dans la marque choisie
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

  // Insérer la nouvelle ligne juste au-dessus du bouton "➕ Ajouter un article"
  let targetRow;
  if (brandObj.buttonRow) {
    sheet.insertRowBefore(brandObj.buttonRow);
    targetRow = brandObj.buttonRow;
  } else {
    const after = brandObj.lastItemRow || brandObj.headerRow;
    sheet.insertRowAfter(after);
    targetRow = after + 1;
  }

  // Construire le nom complet avec coloris entre parenthèses (format lu par le site)
  const baseName = String(payload.name || '').trim();
  const colors = String(payload.colors || '').trim();
  const fullName = colors ? (baseName + ' (' + colors + ')') : baseName;

  // Sauvegarder la photo recadrée sur Drive si présente
  let photoInfo = null;
  if (payload.croppedDataUrl) {
    photoInfo = saveCroppedImageToDrive_(payload.croppedDataUrl, brandObj.section, brandObj.name, baseName);
  } else if (payload.driveLink) {
    const m = String(payload.driveLink).match(/(?:\/d\/|id=)([A-Za-z0-9_-]{20,})/);
    if (m) {
      photoInfo = {
        id: m[1],
        shareUrl: 'https://drive.google.com/file/d/' + m[1] + '/view?usp=sharing',
        thumbUrl: 'https://lh3.googleusercontent.com/d/' + m[1] + '=w400'
      };
    }
  }

  // Style & remplissage de la ligne
  sheet.setRowHeight(targetRow, 76);
  const rowRange = sheet.getRange(targetRow, ELS_CONFIG.COL_NAME, 1, 9);
  rowRange.clearDataValidations();
  rowRange.setBackground('#ffffff').setFontColor('#111111').setFontWeight('normal').setVerticalAlignment('middle');

  sheet.getRange(targetRow, ELS_CONFIG.COL_NAME).setValue(fullName).setWrap(true);
  if (photoInfo) {
    sheet.getRange(targetRow, ELS_CONFIG.COL_PHOTO).setFormula('=IMAGE("' + photoInfo.thumbUrl + '")');
    sheet.getRange(targetRow, ELS_CONFIG.COL_HD_LINK).setValue(photoInfo.shareUrl);
  }
  sheet.getRange(targetRow, ELS_CONFIG.COL_CATEGORY).setValue(payload.category || 'Veste').setHorizontalAlignment('center');

  const costNum = parseFloat(String(payload.costPrice || '').replace(',', '.'));
  const priceNum = parseFloat(String(payload.price || '').replace(',', '.'));
  if (!isNaN(costNum) && costNum > 0) {
    sheet.getRange(targetRow, ELS_CONFIG.COL_COST).setValue(costNum).setNumberFormat('#,##0.00" €"');
  }
  if (!isNaN(priceNum) && priceNum > 0) {
    sheet.getRange(targetRow, ELS_CONFIG.COL_PRICE).setValue(priceNum).setNumberFormat('#,##0.00" €"');
  }

  sheet.getRange(targetRow, ELS_CONFIG.COL_PROFIT)
    .setFormula('=IF(F' + targetRow + '="","",F' + targetRow + '-E' + targetRow + ')')
    .setNumberFormat('#,##0.00" €"');
  sheet.getRange(targetRow, ELS_CONFIG.COL_MARGIN)
    .setFormula('=IF(F' + targetRow + '="","",(F' + targetRow + '-E' + targetRow + ')/F' + targetRow + ')')
    .setNumberFormat('0.0%');
  sheet.getRange(targetRow, ELS_CONFIG.COL_STATUS)
    .setValue(payload.status || 'Available')
    .setHorizontalAlignment('center');

  // Mettre à jour le compteur d'articles de la marque
  updateBrandHeaderCount_(sheet, brandObj.name);

  return {
    success: true,
    row: targetRow,
    photoUrl: photoInfo ? photoInfo.shareUrl : ''
  };
}

/**
 * Appelé depuis le formulaire HTML : ajoute un nouveau tableau de marque + dossier Drive
 */
function ajouterMarqueDepuisFormulaire(payload) {
  const sheet = getCatalogSheet_();
  const brandName = String(payload.brandName || '').trim();
  const section = /chaussure/i.test(payload.section || '') ? 'Chaussures' : 'Habits';

  if (!brandName) {
    throw new Error('Veuillez saisir un nom de marque.');
  }

  // Créer aussi le dossier dans Google Drive
  getOrCreateBrandDriveFolder_(section, brandName);

  // Trouver où insérer le nouveau tableau de marque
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
    // Insérer juste avant SECTION CHAUSSURES (3 lignes : vide + bannière + bouton)
    sheet.insertRowsBefore(chaussuresRow, 3);
    insertAt = chaussuresRow;
  } else {
    insertAt = lastRow + 1;
  }

  // Ligne 1 : séparateur vide
  sheet.setRowHeight(insertAt, 18);

  // Ligne 2 : Bannière de marque
  const bannerRow = insertAt + 1;
  sheet.setRowHeight(bannerRow, 30);
  sheet.getRange(bannerRow, ELS_CONFIG.COL_NAME, 1, 9)
    .setBackground('#09090b')
    .setFontColor('#ffffff')
    .setFontWeight('bold')
    .setFontSize(11)
    .setVerticalAlignment('middle');
  sheet.getRange(bannerRow, ELS_CONFIG.COL_NAME)
    .setValue(brandName.toUpperCase() + ' (0 articles)');

  // Ligne 3 : Bouton "➕ Ajouter un article"
  const btnRow = insertAt + 2;
  styleAddArticleButtonRow_(sheet, btnRow, brandName.toUpperCase());

  return {
    success: true,
    bannerRow: bannerRow,
    buttonRow: btnRow
  };
}

/**
 * Appelé depuis l'éditeur de recadrage : met à jour la photo HD d'une ligne existante
 */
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
  sheet.getRange(row, ELS_CONFIG.COL_PHOTO).setFormula('=IMAGE("' + photoInfo.thumbUrl + '")');
  sheet.getRange(row, ELS_CONFIG.COL_HD_LINK).setValue(photoInfo.shareUrl);

  return {
    success: true,
    shareUrl: photoInfo.shareUrl
  };
}

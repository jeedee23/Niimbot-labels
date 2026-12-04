import { storageTypes, storageFlags } from '../html/storage.js';
export const editableFields = ['title', 'description', 'remark', 'searchTag', 'storageType', 'link'];
export const contentFields = ['title', 'description', 'remark', 'searchTag', 'link', 'photo'];
export const drawerPhotoPattern = /^images\/drawer_(\d{3})_[a-f0-9]{32}\.(jpg|png)$/;

export function validPhoto(photo) {
  return photo === null || (typeof photo === 'string' &&
    (/^images\/MVIMG_\d{8}_\d{6}\.jpg$/.test(photo) || drawerPhotoPattern.test(photo)));
}

export function unusedPhoto(drawers, photo) {
  return photo !== null && validPhoto(photo) && !drawers.some(drawer => drawer.photo === photo);
}

export class InventoryError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function validField(field, value) {
  if (field === 'storageType') return storageTypes.some(type => type.value === value);
  return field === 'searchTag'
    ? Array.isArray(value) && value.length <= 200 && value.every(tag => typeof tag === 'string' && tag.length <= 20000)
    : typeof value === 'string' && value.length <= 20000;
}

export function validateInventory(drawers) {
  if (!Array.isArray(drawers) || drawers.length !== 331) {
    throw new InventoryError(500, 'Inventory must contain exactly 331 drawers.');
  }
  drawers.forEach((drawer, index) => {
    const n = index + 1;
    if (!drawer || drawer.number !== String(n).padStart(3, '0') ||
        drawer.position !== `L${Math.floor((n - 1) / 5) + 1}/${(n - 1) % 5 + 1}` ||
        !editableFields.every(field => field === 'link' && !Object.hasOwn(drawer, 'link') || validField(field, drawer[field])) ||
        !storageTypes.every(type => drawer[type.flag] === (drawer.storageType === type.value)) ||
        !validPhoto(drawer.photo) ||
        !(drawer.sourceLabel === null || typeof drawer.sourceLabel === 'string')) {
      throw new InventoryError(500, `Invalid inventory record at position ${n}.`);
    }

  });
  for (const drawer of drawers) {
    if (!Object.hasOwn(drawer, 'link')) drawer.link = '';
  }
  return drawers;
}

export function applyPhoto(drawers, number, basePhoto, photo) {
  const drawer = drawers.find(item => item.number === number);
  if (!drawer) throw new InventoryError(404, 'Drawer not found.');
  if (drawer.photo !== basePhoto) throw new InventoryError(409, 'This drawer photo was changed elsewhere. Reload to check its current image before uploading again.');
  if (!drawerPhotoPattern.test(photo) || drawerPhotoPattern.exec(photo)[1] !== number) {
    throw new InventoryError(400, 'The new image must belong to this drawer.');
  }
  drawer.photo = photo;
  return drawer;
}

export function validatePatch(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
      Object.keys(payload).some(key => !['base', 'changes'].includes(key)) ||
      !payload.changes || typeof payload.changes !== 'object' || Array.isArray(payload.changes) ||
      !payload.base || typeof payload.base !== 'object' || Array.isArray(payload.base)) {
    throw new InventoryError(400, 'Provide base and changes objects.');
  }
  const fields = Object.keys(payload.changes);
  if (fields.length === 0 || fields.some(field => !editableFields.includes(field) ||
      !validField(field, payload.changes[field]) || !validField(field, payload.base[field])) ||
      Object.keys(payload.base).length !== fields.length ||
      Object.keys(payload.base).some(field => !fields.includes(field))) {
    throw new InventoryError(400, 'Only title, description, remark, searchTag, storageType and link can be edited; include their original values.');
  }
  return fields;
}

export function applyPatch(drawers, number, payload, fields = validatePatch(payload)) {
  const drawer = drawers.find(item => item.number === number);
  if (!drawer) throw new InventoryError(404, 'Drawer not found.');
  if (fields.some(field => JSON.stringify(drawer[field]) !== JSON.stringify(payload.base[field]))) {
    throw new InventoryError(409, 'This drawer was changed elsewhere. Your edits are retained. Export them before reloading and reconciling the changes.');
  }
  for (const field of fields) drawer[field] = payload.changes[field];
  if (fields.includes('storageType')) Object.assign(drawer, storageFlags(drawer.storageType));
  return drawer;
}

export function validateContentUpdates(payload) {
  if (!payload || Object.keys(payload).some(key => !['updates', 'image', 'operation'].includes(key)) ||
      (payload.operation !== undefined && payload.operation !== 'copy') ||
      !Array.isArray(payload.updates) || ![1, 2].includes(payload.updates.length)) {
    throw new InventoryError(400, 'Provide one content replacement or two drawers to swap.');
  }
  const numbers = new Set();
  for (const update of payload.updates) {
    if (!update || Object.keys(update).some(key => !['number', 'base', 'changes'].includes(key)) ||
        !/^\d{3}$/.test(update.number) || numbers.has(update.number)) {
      throw new InventoryError(400, 'Choose distinct drawer numbers.');
    }
    numbers.add(update.number);
    for (const content of [update.base, update.changes]) {
      if (!content || Object.keys(content).length !== contentFields.length ||
          !contentFields.every(field => field === 'photo' ? validPhoto(content[field]) : validField(field, content[field])) ||
          Object.keys(content).some(field => !contentFields.includes(field))) {
        throw new InventoryError(400, 'Include title, description, tags, remark, link and photo only.');
      }
    }
  }
  if (payload.image && ((payload.updates.length !== 1 && payload.operation !== 'copy') || payload.updates[0].changes.photo === null)) {
    throw new InventoryError(400, 'A copied image requires one replacement with a photo.');
  }
  if ((payload.updates.length === 1 || payload.operation === 'copy') && payload.updates[0].changes.photo !== null && !payload.image &&
      payload.updates[0].changes.photo !== payload.updates[0].base.photo) {
    throw new InventoryError(400, 'Include the copied image bytes when replacing a photo.');
  }
  if (payload.operation === 'copy') {
    if (payload.updates.length !== 2 || !contentFields.every(field =>
      JSON.stringify(payload.updates[1].changes[field]) === JSON.stringify(field === 'remark' ?
        appendRemark(payload.updates[1].base.remark, `Copied to ${payload.updates[0].number}`) : payload.updates[1].base[field]))) {
      throw new InventoryError(400, 'A copy must retain the source content and add its destination to the remark.');
    }
  } else if (payload.updates.length === 2 && (payload.image ||
      !contentFields.every(field =>
        JSON.stringify(payload.updates[0].changes[field]) === JSON.stringify(field === 'remark' ?
          appendRemark(payload.updates[1].base.remark, `Swapped with ${payload.updates[1].number}`) : payload.updates[1].base[field]) &&
        JSON.stringify(payload.updates[1].changes[field]) === JSON.stringify(field === 'remark' ?
          appendRemark(payload.updates[0].base.remark, `Swapped with ${payload.updates[0].number}`) : payload.updates[0].base[field])))) {
    throw new InventoryError(400, 'A swap must exchange both complete contents.');
  }

  return payload.updates;
}

export function appendRemark(remark, note) {
  const result = `${remark}${remark && !remark.endsWith('\n') ? '\n' : ''}${note}`;
  if (!validField('remark', result)) throw new InventoryError(400, 'The remark is too long to add the operation history.');
  return result;
}

export function applyContentUpdates(drawers, payload, uploadedPhoto) {
  const updates = validateContentUpdates(payload);
  const targets = updates.map(update => {
    const drawer = drawers.find(item => item.number === update.number);
    if (!drawer) throw new InventoryError(404, 'Drawer not found.');
    if (contentFields.some(field => JSON.stringify(drawer[field]) !== JSON.stringify(update.base[field]))) {
      throw new InventoryError(409, `Drawer ${update.number} was changed elsewhere. No content was replaced; reload before retrying.`);
    }
    if (update.changes.photo !== null && !payload.image &&
        !drawers.some(item => item.photo === update.changes.photo)) {
      throw new InventoryError(409, 'The copied photo is no longer available. Copy the content again.');
    }
    return drawer;
  });
  for (const [index, update] of updates.entries()) {
    for (const field of contentFields) targets[index][field] = structuredClone(update.changes[field]);
    if (uploadedPhoto && index === 0) targets[index].photo = uploadedPhoto;
  }
  return targets;
}

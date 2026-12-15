class FirestoreTimestamp {
  constructor(iso) {
    this.iso = iso;
    this.seconds = Math.floor(Date.parse(iso) / 1000);
    this.nanoseconds = Number((iso.match(/\.(\d+)Z$/)?.[1] || '').padEnd(9, '0'));
  }

  toMillis() { return this.seconds * 1000 + Math.floor(this.nanoseconds / 1000000); }
}

const timestamp = ms => new FirestoreTimestamp(new Date(ms).toISOString());
const encodeFields = fields => Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, encode(value)]));
const decodeFields = fields => Object.fromEntries(Object.entries(fields || {}).map(([key, value]) => [key, decode(value)]));

function encode(value) {
  if (value instanceof FirestoreTimestamp) return { timestampValue: value.iso };
  if (value === null) return { nullValue: null };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Number.isSafeInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  }
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encode) } };
  if (value && typeof value === 'object') return { mapValue: { fields: encodeFields(value) } };
  throw new Error('Giá trị Firestore không hợp lệ.');
}

function decode(value) {
  if ('nullValue' in value) return null;
  if ('booleanValue' in value) return value.booleanValue;
  if ('stringValue' in value) return value.stringValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('timestampValue' in value) return new FirestoreTimestamp(value.timestampValue);
  if ('mapValue' in value) return decodeFields(value.mapValue.fields);
  if ('arrayValue' in value) return (value.arrayValue.values || []).map(decode);
  throw new Error('Kiểu dữ liệu Firestore không được dùng trong lịch làm việc.');
}

const operators = { '==': 'EQUAL', '>': 'GREATER_THAN', '>=': 'GREATER_THAN_OR_EQUAL', '<=': 'LESS_THAN_OR_EQUAL', '<': 'LESS_THAN' };

function createFirestore({ projectId, request, newId, wait = () => {} }) {
  const documents = 'projects/' + projectId + '/databases/(default)/documents';

  class Reference {
    constructor(path) {
      this.path = path;
      this.name = documents + '/' + path;
      this.id = path.split('/').pop();
    }

    async get() { return (await getAll(this))[0]; }
  }

  function snapshot(ref, found) {
    const fields = found ? decodeFields(found.fields) : undefined;
    return {
      ref, id: ref.id, exists: !!found,
      updateTime: found?.updateTime ? new FirestoreTimestamp(found.updateTime) : undefined,
      data: () => fields,
      get: key => fields?.[key],
    };
  }

  async function batchGet(refs, transaction) {
    const response = await request(documents + ':batchGet', {
      documents: refs.map(ref => ref.name), ...(transaction ? { transaction } : {}),
    });
    const found = new Map(response.filter(row => row.found).map(row => [row.found.name, row.found]));
    return refs.map(ref => snapshot(ref, found.get(ref.name)));
  }

  const getAll = (...refs) => batchGet(refs);

  class Query {
    constructor(name, filters = [], sort = null, maximum = null) {
      this.name = name;
      this.filters = filters;
      this.sort = sort;
      this.maximum = maximum;
    }

    where(fieldPath, op, value) {
      return new Query(this.name, [...this.filters, { fieldFilter: {
        field: { fieldPath }, op: operators[op], value: encode(value),
      } }], this.sort, this.maximum);
    }

    orderBy(fieldPath, direction = 'asc') {
      return new Query(this.name, this.filters, {
        field: { fieldPath }, direction: direction === 'desc' ? 'DESCENDING' : 'ASCENDING',
      }, this.maximum);
    }

    limit(maximum) { return new Query(this.name, this.filters, this.sort, maximum); }

    async get(transaction) {
      const structuredQuery = { from: [{ collectionId: this.name }] };
      if (this.filters.length === 1) structuredQuery.where = this.filters[0];
      if (this.filters.length > 1) structuredQuery.where = { compositeFilter: { op: 'AND', filters: this.filters } };
      if (this.sort) structuredQuery.orderBy = [this.sort];
      if (this.maximum) structuredQuery.limit = this.maximum;
      const response = await request(documents + ':runQuery', {
        structuredQuery, ...(transaction ? { transaction } : {}),
      });
      const docs = response.filter(row => row.document).map(({ document }) =>
        snapshot(new Reference(document.name.slice(documents.length + 1)), document));
      return { docs, empty: !docs.length };
    }
  }

  class Collection extends Query {
    doc(id = newId()) { return new Reference(this.name + '/' + id); }
  }

  async function runTransaction(apply) {
    for (let attempt = 0; ; attempt++) {
      const { transaction } = await request(documents + ':beginTransaction', { options: { readWrite: {} } });
      const writes = [];
      const write = (ref, fields, currentDocument, updateMask) => {
        writes.push({
          update: { name: ref.name, fields: encodeFields(fields) },
          ...(currentDocument ? { currentDocument } : {}),
          ...(updateMask ? { updateMask } : {}),
        });
      };
      const tx = {
        get: async target => target instanceof Reference ? (await batchGet([target], transaction))[0] : target.get(transaction),
        getAll: (...refs) => batchGet(refs, transaction),
        set: (ref, fields) => write(ref, fields),
        create: (ref, fields) => write(ref, fields, { exists: false }),
        update: (ref, fields) => write(ref, fields, { exists: true }, { fieldPaths: Object.keys(fields) }),
        delete: ref => writes.push({ delete: ref.name }),
      };
      try {
        const result = await apply(tx);
        await request(documents + (writes.length ? ':commit' : ':rollback'),
          writes.length ? { transaction, writes } : { transaction });
        return result;
      } catch (error) {
        try { await request(documents + ':rollback', { transaction }); } catch { /* The server may have already closed it. */ }
        if (error.code !== 'ABORTED' || attempt >= 3) throw error;
        await wait(150 * (attempt + 1) + Math.floor(Math.random() * 150));
      }
    }
  }

  return { doc: path => new Reference(path), collection: name => new Collection(name), getAll, runTransaction };
}

module.exports = { createFirestore, timestamp, encodeFields, decodeFields };

'use strict';
// Data-only graph transport: preserve cycles, identity and original rule-class prototypes.
function encodeGraph(root) {
  const nodes = [], seen = new Map();
  function encode(value) {
    if (value === undefined) return { $undefined: true };
    if (typeof value === 'number' && !Number.isFinite(value)) return { $number: String(value) };
    if (value === null || typeof value !== 'object') return typeof value === 'function' ? { $undefined: true } : value;
    if (seen.has(value)) return { $ref: seen.get(value) };
    const id = nodes.length;
    seen.set(value, id);
    const type = Array.isArray(value) ? 'Array' : value.constructor?.name || 'Object';
    const node = { type, props: {} };
    nodes.push(node);
    if (type === 'Date') node.value = value.toISOString();
    else if (type === 'Map') node.entries = [...value.entries()].map(([k, v]) => [encode(k), encode(v)]);
    else if (type === 'Set') node.entries = [...value.values()].map(encode);
    else for (const key of Object.keys(value)) {
      if (typeof value[key] !== 'function') node.props[key] = encode(value[key]);
    }
    return { $ref: id };
  }
  return { version: 1, root: encode(root), nodes };
}
function decodeGraph(graph, classes = {}) {
  if (graph.version !== 1 || !Array.isArray(graph.nodes) || graph.nodes.length > 200000) throw new Error('Invalid state graph');
  const objects = graph.nodes.map(n => {
    if (n.type === 'Array') return [];
    if (n.type === 'Object') return {};
    if (n.type === 'Date') return new Date(n.value);
    if (n.type === 'Map') return new Map();
    if (n.type === 'Set') return new Set();
    if (!Object.prototype.hasOwnProperty.call(classes, n.type)) throw new Error('Unrecognized rule class: ' + n.type);
    return Object.create(classes[n.type].prototype);
  });
  function decode(v) {
    if (v && typeof v === 'object') {
      if ('$ref' in v) {
        if (!Number.isInteger(v.$ref) || v.$ref < 0 || v.$ref >= objects.length) throw new Error('Invalid state reference');
        return objects[v.$ref];
      }
      if (v.$undefined) return undefined;
      if ('$number' in v) return Number(v.$number);
      throw new Error('Invalid encoded value');
    }
    return v;
  }
  graph.nodes.forEach((n, i) => {
    const target = objects[i];
    if (n.type === 'Map') for (const [k, v] of n.entries) target.set(decode(k), decode(v));
    else if (n.type === 'Set') for (const v of n.entries) target.add(decode(v));
    else for (const [key, value] of Object.entries(n.props)) {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error('Unsafe graph property');
      target[key] = decode(value);
    }
  });
  return decode(graph.root);
}
module.exports = { encodeGraph, decodeGraph };

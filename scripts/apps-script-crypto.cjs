function createHash() {
  return {
    update(text) {
      const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8);
      return { digest: () => bytes.map(byte => (byte & 255).toString(16).padStart(2, '0')).join('') };
    },
  };
}

module.exports = { createHash, randomUUID: () => Utilities.getUuid() };

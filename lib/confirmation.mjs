export async function waitForConfirmation(hash, read, delay, attempts = 80) {
  for (let i = 0; i < attempts; i++) {
    try {
      const result = await read(hash);
      if (result.stage !== "pending") return result;
    } catch {
      /* Read errors do not establish failure or justify resubmission. */
    }
    await delay();
  }
  return { hash, stage: "pending" };
}

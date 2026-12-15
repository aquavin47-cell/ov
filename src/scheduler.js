// Penjadwal siklus poll yang terserialisasi.
//
// Bug yang dicegah: setInterval poll kandidat (60dtk) dan poll posisi
// (30dtk) sebelumnya berjalan bebas tumpang tindih. Satu siklus bisa
// lebih lama dari intervalnya (enrichment + RugCheck + high + quote
// berurutan, tiap request timeout 8-15dtk), sehingga dua siklus
// kandidat bisa membuka posisi mint yang sama / melewati maks posisi,
// dan dua siklus posisi bisa menutup posisi yang sama dua kali
// (PnL dobel masuk saldo dan expectancy). Di sini semua siklus antre
// satu per satu; siklus bernama sama yang sudah antre tidak didobelkan
// (poll berikutnya yang segar lebih berguna daripada antrean basi).

export function createCycleRunner(onError = () => {}) {
  let chain = Promise.resolve();
  const queued = new Set();
  let running = null;
  return {
    // Mengembalikan promise hasil siklus, atau null bila siklus bernama
    // sama sudah antre/berjalan (dilewati, bukan didobelkan).
    run(name, fn) {
      if (running === name || queued.has(name)) return null;
      queued.add(name);
      const task = chain.then(async () => {
        queued.delete(name);
        running = name;
        try { return await fn(); }
        catch (e) { onError(name, e); return undefined; }
        finally { running = null; }
      });
      // Rantai tidak boleh putus karena satu siklus gagal.
      chain = task.then(() => {}, () => {});
      return task;
    },
    pending: () => [...queued],
    running: () => running,
  };
}

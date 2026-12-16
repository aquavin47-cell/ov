// Penjadwal siklus poll yang terserialisasi per jalur (lane).
//
// Bug yang dicegah: setInterval poll kandidat (60dtk) dan poll posisi
// sebelumnya berjalan bebas tumpang tindih sesama jenisnya. Satu
// siklus bisa lebih lama dari intervalnya (enrichment + RugCheck +
// high + quote berurutan, tiap request timeout 8-15dtk), sehingga dua
// siklus kandidat bisa membuka posisi mint yang sama / melewati maks
// posisi, dan dua siklus posisi bisa menutup posisi yang sama dua
// kali (PnL dobel masuk saldo dan expectancy). Di sini siklus dalam
// satu runner antre satu per satu; siklus bernama sama yang sudah
// antre tidak didobelkan (poll berikutnya yang segar lebih berguna
// daripada antrean basi).
//
// Perbaikan 16 Des 2026: kandidat dan posisi memakai runner TERPISAH.
// Antrean bersama membuat poll posisi menunggu siklus kandidat penuh
// (sekuensial per mint), exit telat jauh di atas intervalnya. Dua
// jalur boleh berjalan bersamaan karena open/close di paper.js
// idempoten dan memeriksa maks posisi/mint sama secara sinkron, dan
// save() menulis state sinkron atomik. Yang tetap dilarang adalah
// tumpang tindih sesama jenis, dan itu dijaga runner masing-masing.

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

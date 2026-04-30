require("dotenv").config();
const TelegramBot = require("node-telegram-bot-api");
const { createClient } = require("@supabase/supabase-js");

const express = require("express");
const {
  createPakasirTransaction,
  generateQRBuffer,
} = require("./modules/payment");

// --- KONFIGURASI EXPRESS (WEBHOOK) ---
const app = express();
app.use(express.json());

// Endpoint Webhook untuk Pakasir
app.post("/webhook-pakasir", async (req, res) => {
  console.log("📩 Webhook Masuk:", req.body);
  const { order_id, status, amount } = req.body;

  if (status === "completed") {
    const { data: trx } = await supabase
      .from("transaksi")
      .select("*")
      .eq("order_id", order_id)
      .single();

    if (trx && trx.status !== "completed") {
      await supabase
        .from("transaksi")
        .update({ status: "completed" })
        .eq("order_id", order_id);
      console.log("✅ Pembayaran Valid, mengirim stok...");
      // Ganti panggilannya jadi begini:
      await kirimAkunOtomatis(
        trx.chat_id,
        trx.kode_varian,
        order_id,
        req.body,
        trx.qty,
      );
    }
  }
  res.send("OK");
});

app.listen(3000, "0.0.0.0", () => {
  console.log("🚀 Server Webhook KALL STORE aktif di semua IP");
});

const bot = new TelegramBot(process.env.BOT_TOKEN, { polling: true });
const supabase = createClient(process.env.SB_URL, process.env.SB_KEY);

// ID Admin (Bisa tambah banyak)
const ADMIN_IDS = [6113803799]; // Ganti dengan ID kamu
const isAdmin = (id) => ADMIN_IDS.includes(id);

// State untuk melacak proses admin (Step-by-step)
const adminState = {};

const userCart = {};

async function sendKatalog(chatId, page = 1, messageId = null) {
  const limit = 2;
  const offset = (page - 1) * limit;

  const {
    data: products,
    count,
    error,
  } = await supabase
    .from("produk")
    .select("*", { count: "exact" })
    .order("id", { ascending: true })
    .range(offset, offset + limit - 1);

  if (error || !products) return;

  const totalPages = Math.ceil(count / limit);

  let caption = `✨ ────────────── ✨\n`;
  caption += `💎   *KALL STORE CATALOG* 💎\n`;
  caption += `✨ ────────────── ✨\n\n`;

  const keyboardButtons = [];
  let numericRow = [];

  for (let i = 0; i < products.length; i++) {
    const p = products[i];
    const globalIndex = offset + i + 1;

    const { data: vData } = await supabase
      .from("varian")
      .select("stok")
      .eq("kode_produk", p.kode_produk);

    const totalStok = vData
      ? vData.reduce((acc, curr) => acc + (curr.stok || 0), 0)
      : 0;

    const statusIcon = totalStok > 0 ? "✅" : "❌";
    const statusText =
      totalStok > 0 ? `Ready: \`${totalStok}\` unit` : `*SOLD OUT*`;
    let icon = p.nama_produk.toLowerCase().includes("netflix") ? "📺" : "📦";

    caption += `${icon} *[ ${globalIndex} ]* ${p.nama_produk.toUpperCase()}\n`;
    caption += `└─ ${statusIcon} ${statusText}\n\n`;

    numericRow.push({ text: `${globalIndex}` });
    if (numericRow.length === 5) {
      keyboardButtons.push(numericRow);
      numericRow = [];
    }
  }

  if (numericRow.length > 0) keyboardButtons.push(numericRow);
  keyboardButtons.push([{ text: "🏷️ List Produk" }, { text: "🎟️ Voucher" }]);
  keyboardButtons.push([{ text: "📁 Laporan Stok" }]);

  const inlineButtons = [];
  if (totalPages > 1) {
    const navRow = [];
    if (page > 1)
      navRow.push({ text: "⬅️ Prev", callback_data: `listpage_${page - 1}` });
    navRow.push({
      text: `Hal ${page}/${totalPages}`,
      callback_data: "no_func",
    });
    if (page < totalPages)
      navRow.push({ text: "Next ➡️", callback_data: `listpage_${page + 1}` });
    inlineButtons.push(navRow);
  }

  if (messageId) {
    // 1. Update Katalog Utama
    await bot
      .editMessageText(caption, {
        chat_id: chatId,
        message_id: messageId,
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: inlineButtons },
      })
      .catch(() => {});

    // 2. Hapus instruksi lama & kirim baru (Biar keyboard angka berubah)
    if (userCart[chatId + "_last_nav"]) {
      bot.deleteMessage(chatId, userCart[chatId + "_last_nav"]).catch(() => {});
    }

    bot
      .sendMessage(chatId, `📍 *Halaman ${page}*`, {
        parse_mode: "Markdown",
        reply_markup: { keyboard: keyboardButtons, resize_keyboard: true },
      })
      .then((m) => {
        userCart[chatId + "_last_nav"] = m.message_id;
      });
  } else {
    bot.sendMessage(chatId, caption, {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard: inlineButtons },
    });

    bot
      .sendMessage(chatId, "📍 *Pilih nomor produk:*", {
        parse_mode: "Markdown",
        reply_markup: { keyboard: keyboardButtons, resize_keyboard: true },
      })
      .then((m) => {
        userCart[chatId + "_last_nav"] = m.message_id;
      });
  }
}

bot.on("message", async (msg) => {
  const text = msg.text;
  const chatId = msg.chat.id;

  // List tombol menu utama agar tidak dianggap sebagai input nama/kode
  const menuButtons = [
    "🏷️ List Produk",
    "🎟️ Voucher",
    "📁 Laporan Stok",
    "/start",
    "/cancel",
    "❌ Batal",
    "/addp",
    "/remp",
    "/editp",
    "/varian",
    "/addstok",
  ];

  // Fungsi helper untuk membatalkan proses
  const cancelAdmin = (id) => {
    delete adminState[id];
  };

  // Handle Proses Admin Berlangsung (Add, Edit, Remove)
  if (adminState[chatId] && isAdmin(chatId)) {
    // 1. CEK PEMBATALAN (Diletakkan paling atas di dalam blok adminState)
    if (
      text === "❌ Batal" ||
      text === "❌ Batal Tambah Produk" ||
      text === "/cancel" ||
      menuButtons.includes(text)
    ) {
      delete adminState[chatId]; // Hapus state agar bot tidak "menunggu" lagi

      // Jika yang ditekan adalah tombol menu utama, jangan kirim pesan "Proses dibatalkan"
      if (menuButtons.includes(text) && text !== "❌ Batal") return;

      return bot.sendMessage(chatId, "✅ *Proses admin telah dibatalkan.*", {
        reply_markup: {
          keyboard: [
            [{ text: "🏷️ List Produk" }, { text: "🎟️ Voucher" }],
            [{ text: "📁 Laporan Stok" }],
          ],
          resize_keyboard: true,
        },
      });
    }

    const state = adminState[chatId];

    // Step 1: Terima Nama Produk
    if (state.step === "WAITING_NAME") {
      adminState[chatId].nama_produk = text;
      adminState[chatId].step = "WAITING_KODE";
      return bot.sendMessage(
        chatId,
        `✅ Nama: *${text}*\n\nSekarang masukkan **Kode Produk** (Tanpa spasi, contoh: \`nfx-ind\`) :`,
        {
          parse_mode: "Markdown",
          reply_markup: {
            keyboard: [[{ text: "❌ Batal Tambah Produk" }]],
            resize_keyboard: true,
          },
        },
      );
    }

    // Step 2: Terima Kode & Simpan
    if (state.step === "WAITING_KODE") {
      const kode_produk = text.toLowerCase().trim().replace(/\s+/g, "-");
      const nama_produk = state.nama_produk;

      // Cek apakah kode sudah ada sebelum insert (opsional, tapi lebih user-friendly)
      const { error } = await supabase
        .from("produk")
        .insert([{ nama_produk, kode_produk }]);

      if (error) {
        // JANGAN delete adminState dulu agar admin bisa langsung coba ketik kode lain
        return bot.sendMessage(
          chatId,
          `❌ *Gagal!* Kode \`${kode_produk}\` sudah digunakan.\n\nSilakan masukkan **Kode Produk** yang lain:`,
          {
            parse_mode: "Markdown",
            reply_markup: {
              keyboard: [[{ text: "❌ Batal Tambah Produk" }]],
              resize_keyboard: true,
            },
          },
        );
      }

      // Jika Berhasil, baru hapus state
      cancelAdmin(chatId);
      return bot.sendMessage(
        chatId,
        `✨ *BERHASIL!*\nProduk *${nama_produk}* telah aktif.`,
        {
          reply_markup: {
            keyboard: [
              [{ text: "🏷️ List Produk" }, { text: "🎟️ Voucher" }],
              [{ text: "📁 Laporan Stok" }],
            ],
            resize_keyboard: true,
          },
        },
      );
    }

    // --- STEP REMOVE ---
    if (state.step === "WAITING_REMOVE_KODE") {
      const target = text.trim().toLowerCase(); // Paksa jadi kecil dan hapus spasi

      // Kita cek dulu apakah kodenya ada
      const { data: check } = await supabase
        .from("produk")
        .select("kode_produk")
        .eq("kode_produk", target)
        .single();

      if (!check) {
        return bot.sendMessage(
          chatId,
          `❌ Kode \`${target}\` tidak ditemukan. Silakan masukkan kode yang benar:`,
          {
            parse_mode: "Markdown",
            reply_markup: {
              keyboard: [[{ text: "❌ Batal" }]],
              resize_keyboard: true,
            },
          },
        );
      }

      const { error } = await supabase
        .from("produk")
        .delete()
        .eq("kode_produk", target);

      if (error)
        return bot.sendMessage(
          chatId,
          "❌ Gagal menghapus. Terjadi kesalahan database.",
        );

      cancelAdmin(chatId);
      return bot.sendMessage(
        chatId,
        `✅ Produk \`${target}\` berhasil dihapus!`,
        {
          reply_markup: {
            keyboard: [
              [{ text: "🏷️ List Produk" }, { text: "🎟️ Voucher" }],
              [{ text: "📁 Laporan Stok" }],
            ],
            resize_keyboard: true,
          },
        },
      );
    }

    // --- STEP EDIT (Pilih Target) ---
    if (state.step === "WAITING_EDIT_TARGET") {
      const target = text.trim().toLowerCase();

      const { data: check, error: fetchErr } = await supabase
        .from("produk")
        .select("*") // Memastikan mengambil ID, Nama, dan Kode
        .eq("kode_produk", target)
        .single();

      if (!check || fetchErr) {
        return bot.sendMessage(
          chatId,
          `❌ Kode \`${target}\` tidak ditemukan. Masukkan kode yang benar:`,
        );
      }

      adminState[chatId].target_id = check.id; // ID ini sangat penting untuk proses update
      adminState[chatId].old_kode = check.kode_produk;
      adminState[chatId].old_nama = check.nama_produk;
      adminState[chatId].step = "CHOOSE_EDIT_FIELD";

      return bot.sendMessage(
        chatId,
        `📦 *Produk:* ${check.nama_produk}\n🔑 *Kode:* \`${check.kode_produk}\`\n\nApa yang ingin diubah?`,
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [
              [{ text: "📝 Nama Produk", callback_data: "edit_field_nama" }],
              [{ text: "🔑 Kode Produk", callback_data: "edit_field_kode" }],
              [{ text: "🔄 Keduanya", callback_data: "edit_field_both" }],
            ],
          },
        },
      );
    }

    // --- STEP EDIT (Input Nama Baru) ---
    if (state.step === "WAITING_NEW_NAME") {
      adminState[chatId].new_nama = text.trim();
      if (state.mode === "both") {
        adminState[chatId].step = "WAITING_NEW_KODE";
        return bot.sendMessage(
          chatId,
          "Sip! Sekarang masukkan **Kode Produk Baru**:",
          {
            reply_markup: {
              keyboard: [[{ text: "❌ Batal" }]], // Pastikan tombol ini muncul
              resize_keyboard: true,
            },
          },
        );
      } else {
        return prosesUpdateProduk(chatId);
      }
    }

    // --- STEP EDIT (Input Kode Baru) ---
    if (state.step === "WAITING_NEW_KODE") {
      adminState[chatId].new_kode = text
        .trim()
        .toLowerCase()
        .replace(/\s+/g, "-");
      return prosesUpdateProduk(chatId);
    }

    // --- STEP: Pilih Produk Induk untuk Varian ---
    if (state.step === "WAITING_VARIAN_TARGET") {
      const target = text.trim().toLowerCase();
      const { data: check } = await supabase
        .from("produk")
        .select("*")
        .eq("kode_produk", target)
        .single();

      if (!check)
        return bot.sendMessage(
          chatId,
          "❌ Kode produk tidak ditemukan. Coba lagi:",
        );

      adminState[chatId].parent_kode = target;
      adminState[chatId].step = "CHOOSE_VARIAN_ACTION";

      return bot.sendMessage(
        chatId,
        `📦 *Produk:* ${check.nama_produk}\nApa yang ingin kamu lakukan pada varian produk ini?`,
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [
              [{ text: "➕ Tambah Varian", callback_data: `vaction_add` }],
              [{ text: "✏️ Edit Varian", callback_data: `vaction_edit` }],
              [{ text: "🗑️ Hapus Varian", callback_data: `vaction_del` }],
            ],
          },
        },
      );
    }

    // --- STEP: Input Data Tambah Varian (Nama|Harga|KodeVarian) ---
    if (state.step === "WAITING_V_ADD_DATA") {
      const parts = text.split("|");
      if (parts.length < 3)
        return bot.sendMessage(
          chatId,
          "⚠️ Format salah! Gunakan: `Nama|Harga|KodeVarian`\nContoh: `1 Bulan|15000|nfx-1bln`",
          { parse_mode: "Markdown" },
        );

      const [nama, harga, kodeVarian] = parts.map((p) => p.trim());

      const { error } = await supabase.from("varian").insert([
        {
          kode_produk: state.parent_kode,
          nama_varian: nama,
          harga_varian: parseInt(harga),
          kode_varian: kodeVarian.toLowerCase(),
          stok: 0, // Default stok 0, nanti diisi via /addstok
        },
      ]);

      if (error)
        return bot.sendMessage(
          chatId,
          "❌ Gagal! Kode varian mungkin sudah ada.",
        );

      delete adminState[chatId];
      return bot.sendMessage(
        chatId,
        `✅ Varian *${nama}* berhasil ditambahkan!`,
        {
          parse_mode: "Markdown",
          reply_markup: {
            keyboard: [
              [{ text: "🏷️ List Produk" }, { text: "🎟️ Voucher" }],
              [{ text: "📁 Laporan Stok" }],
            ],
            resize_keyboard: true,
          },
        },
      );
    }

    // --- STEP: Pilih Target Varian yang mau Diedit ---
    if (state.step === "WAITING_V_EDIT_TARGET") {
      const targetText = text.trim().toLowerCase();
      const { data: vCheck } = await supabase
        .from("varian")
        .select("*")
        .eq("kode_varian", targetText)
        .single();

      if (!vCheck) {
        return bot.sendMessage(
          chatId,
          "❌ Kode varian tidak ditemukan. Masukkan kode yang benar:",
        );
      }

      adminState[chatId].v_target_id = vCheck.id;
      adminState[chatId].step = "CHOOSE_V_EDIT_FIELD";

      return bot.sendMessage(
        chatId,
        `🔹 *Varian:* ${vCheck.nama_varian}\n💰 *Harga:* Rp${vCheck.harga_varian.toLocaleString()}\n📝 *Deskripsi:* ${vCheck.deskripsi_varian || "-"}\n\nApa yang ingin diubah?`,
        {
          parse_mode: "Markdown",
          reply_markup: {
            inline_keyboard: [
              [
                { text: "📝 Nama Varian", callback_data: "ve_field_nama" },
                { text: "💰 Harga", callback_data: "ve_field_harga" },
              ],
              [
                {
                  text: "📖 Deskripsi Produk",
                  callback_data: "ve_field_deskripsi",
                },
              ], // TOMBOL BARU
              [{ text: "🔑 Kode Varian", callback_data: "ve_field_kode" }],
            ],
          },
        },
      );
    }

    // --- FIX: STEP TERIMA INPUT PERUBAHAN VARIAN ---
    if (state.step === "WAITING_V_NEW_VAL") {
      const newVal = text.trim();
      const field = state.v_field;
      let updateData = {};

      if (field === "nama_varian") updateData.nama_varian = newVal;
      if (field === "deskripsi_varian") updateData.deskripsi_varian = newVal; // TAMBAHKAN INI
      if (field === "harga_varian")
        updateData.harga_varian = parseInt(newVal.replace(/[^0-9]/g, ""));
      if (field === "kode_varian")
        updateData.kode_varian = newVal.toLowerCase().replace(/\s+/g, "-");

      const { error } = await supabase
        .from("varian")
        .update(updateData)
        .eq("id", state.v_target_id);

      if (error) return bot.sendMessage(chatId, "❌ Gagal mengupdate data.");

      delete adminState[chatId];
      return bot.sendMessage(chatId, "✅ *Data Varian berhasil diperbarui!*", {
        parse_mode: "Markdown",
        reply_markup: {
          keyboard: [
            [{ text: "🏷️ List Produk" }, { text: "🎟️ Voucher" }],
            [{ text: "📁 Laporan Stok" }],
          ],
          resize_keyboard: true,
        },
      });
    }

    // --- FIX: STEP HAPUS VARIAN ---
    if (state.step === "WAITING_V_DEL_KODE") {
      const targetV = text.trim().toLowerCase();
      const { error } = await supabase
        .from("varian")
        .delete()
        .eq("kode_varian", targetV);

      if (error) return bot.sendMessage(chatId, "❌ Gagal menghapus varian.");

      delete adminState[chatId];

      return bot.sendMessage(
        chatId,
        `✅ Varian \`${targetV}\` berhasil dihapus!`,
        {
          reply_markup: {
            keyboard: [
              [{ text: "🏷️ List Produk" }, { text: "🎟️ Voucher" }],
              [{ text: "📁 Laporan Stok" }],
            ],
            resize_keyboard: true,
          },
        },
      );
    }

    // Step 1: Setelah admin ketik kode produk
    if (state.step === "WAITING_STOK_PRODUCT") {
      const target = text.trim().toLowerCase();
      const { data: variants } = await supabase
        .from("varian")
        .select("*")
        .eq("kode_produk", target);

      if (!variants || variants.length === 0)
        return bot.sendMessage(chatId, "❌ Produk gapunya varian.");

      adminState[chatId].step = "WAITING_STOK_VARIAN"; // Update step
      let vList = "📥 Pilih **Kode Varian**:\n";
      variants.forEach(
        (v) => (vList += `\n- ${v.nama_varian} (\`${v.kode_varian}\`)`),
      );
      return bot.sendMessage(chatId, vList, { parse_mode: "Markdown" });
    }

    // Step 2: Setelah admin ketik kode varian
    // --- STEP: INPUT AKUN (BULK) ---
    if (state.step === "WAITING_STOK_VARIAN") {
      adminState[chatId].target_v_kode = text.toLowerCase().trim();
      adminState[chatId].step = "WAITING_ACCOUNTS_BULK";
      return bot.sendMessage(
        chatId,
        "📧 *Kirim Daftar Akun (Bulk):*\n\n_Pisahkan antar akun dengan baris baru (Enter)_",
        { parse_mode: "Markdown" },
      );
    }

    // --- STEP: INPUT SATU INSTRUKSI UNTUK SEMUA ---
    if (state.step === "WAITING_ACCOUNTS_BULK") {
      const lines = text
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l !== "");
      if (lines.length === 0)
        return bot.sendMessage(chatId, "❌ Akun tidak boleh kosong.");

      adminState[chatId].temp_accounts = lines;
      adminState[chatId].step = "WAITING_SINGLE_INSTRUCTION";
      return bot.sendMessage(
        chatId,
        "📝 *Kirim Instruksi & Garansi:*\n\n_Cukup kirim sekali, akan otomatis dipakai untuk semua akun di atas._",
        { parse_mode: "Markdown" },
      );
    }

    // --- STEP: FINAL SIMPAN & SYNC ---
    if (
      state.step === "SINGLE_INSTRUCTION" ||
      state.step === "WAITING_SINGLE_INSTRUCTION"
    ) {
      const instruksiFinal = text;
      const accounts = state.temp_accounts;
      const vKode = state.target_v_kode;

      const dataToInsert = accounts.map((acc) => ({
        kode_varian: vKode,
        data_akun: acc,
        instruksi: instruksiFinal,
        status: "available",
      }));

      // 1. Simpan ke stok_detail
      const { error } = await supabase.from("stok_detail").insert(dataToInsert);
      if (error)
        return bot.sendMessage(
          chatId,
          "❌ Gagal simpan ke DB: " + error.message,
        );

      // 2. GLOBAL SYNC: Update SEMUA stok di tabel varian
      const { data: allV } = await supabase
        .from("varian")
        .select("kode_varian");
      if (allV) {
        for (const v of allV) {
          const { count } = await supabase
            .from("stok_detail")
            .select("*", { count: "exact", head: true })
            .eq("kode_varian", v.kode_varian)
            .eq("status", "available");

          await supabase
            .from("varian")
            .update({ stok: count || 0 })
            .eq("kode_varian", v.kode_varian);
        }
      }

      delete adminState[chatId];
      return bot.sendMessage(
        chatId,
        `✅ Berhasil menambah *${dataToInsert.length}* akun!\nSemua stok varian telah disinkronkan.`,
        {
          parse_mode: "Markdown",
          reply_markup: {
            keyboard: [[{ text: "🏷️ List Produk" }]],
            resize_keyboard: true,
          },
        },
      );
    }
  }

  // --- LOGIKA ADMIN: ADD PRODUCT (/addp) ---
  if (text === "/addp" && isAdmin(chatId)) {
    adminState[chatId] = { step: "WAITING_NAME" };
    return bot.sendMessage(
      chatId,
      "📝 *[ADD PRODUCT]*\nMasukkan **Nama Produk**:\n\n_Ketik /cancel atau klik tombol di bawah untuk batal._",
      {
        parse_mode: "Markdown",
        reply_markup: {
          keyboard: [[{ text: "❌ Batal Tambah Produk" }]],
          resize_keyboard: true,
          one_time_keyboard: true,
        },
      },
    );
  }

  // --- LOGIKA ADMIN: REMOVE PRODUCT (/remp) ---
  // --- LOGIKA ADMIN: REMOVE PRODUCT (/remp) ---
  if (text === "/remp" && isAdmin(chatId)) {
    const { data: products } = await supabase
      .from("produk")
      .select("*")
      .order("id", { ascending: true });

    if (!products || products.length === 0)
      return bot.sendMessage(chatId, "📭 Belum ada produk di database.");

    // DEFISINISIKAN DI SINI
    let listText =
      "🗑️ *[REMOVE PRODUCT]*\n\nSilakan ketik **Kode Produk** yang ingin dihapus:\n\n";
    products.forEach((p, i) => {
      listText += `${i + 1}. ${p.nama_produk} (\`${p.kode_produk}\`)\n`;
    });

    adminState[chatId] = { step: "WAITING_REMOVE_KODE" };
    return bot.sendMessage(chatId, listText, {
      parse_mode: "Markdown",
      reply_markup: {
        keyboard: [[{ text: "❌ Batal" }]],
        resize_keyboard: true,
      },
    });
  }

  // --- LOGIKA ADMIN: EDIT PRODUCT (/editp) ---
  if (text === "/editp" && isAdmin(chatId)) {
    const { data: products } = await supabase
      .from("produk")
      .select("*")
      .order("id", { ascending: true });

    if (!products || products.length === 0)
      return bot.sendMessage(chatId, "📭 Belum ada produk untuk diedit.");

    // DEFISINISIKAN DI SINI
    let listText =
      "✏️ *[EDIT PRODUCT]*\n\nMasukkan **Kode Produk** yang ingin diubah:\n\n";
    products.forEach((p, i) => {
      listText += `${i + 1}. ${p.nama_produk} (\`${p.kode_produk}\`)\n`;
    });

    adminState[chatId] = { step: "WAITING_EDIT_TARGET" };
    return bot.sendMessage(chatId, listText, {
      parse_mode: "Markdown",
      reply_markup: {
        keyboard: [[{ text: "❌ Batal" }]],
        resize_keyboard: true,
      },
    });
  }

  // --- LOGIKA ADMIN: INPUT STOK BULK (/addstok) ---
  if (text === "/addstok" && isAdmin(chatId)) {
    const { data: products } = await supabase
      .from("produk")
      .select("*")
      .order("id", { ascending: true });

    if (!products || products.length === 0)
      return bot.sendMessage(
        chatId,
        "📭 Belum ada produk. Tambah produk dulu.",
      );

    let listText =
      "📦 *[TAMBAH STOK BULK]*\n\nSilakan pilih **Kode Produk** yang ingin diisi stoknya:\n\n";
    products.forEach((p, i) => {
      listText += `${i + 1}. ${p.nama_produk} (\`${p.kode_produk}\`)\n`;
    });

    adminState[chatId] = { step: "WAITING_STOK_PRODUCT" };
    return bot.sendMessage(chatId, listText, {
      parse_mode: "Markdown",
      reply_markup: {
        keyboard: [[{ text: "❌ Batal" }]],
        resize_keyboard: true,
      },
    });
  }

  // --- LOGIKA ADMIN: KELOLA VARIAN (/varian) ---
  if (text === "/varian" && isAdmin(chatId)) {
    const { data: products } = await supabase
      .from("produk")
      .select("*")
      .order("id", { ascending: true });
    if (!products || products.length === 0)
      return bot.sendMessage(
        chatId,
        "📭 Belum ada produk. Tambah produk dulu pakai /addp.",
      );

    let listText =
      "⚙️ *[KELOLA VARIAN]*\n\nSilakan pilih **Kode Produk** yang ingin dikelola variannya:\n\n";
    products.forEach((p, i) => {
      listText += `${i + 1}. ${p.nama_produk} (\`${p.kode_produk}\`)\n`;
    });

    adminState[chatId] = { step: "WAITING_VARIAN_TARGET" };
    return bot.sendMessage(chatId, listText, {
      parse_mode: "Markdown",
      reply_markup: {
        keyboard: [[{ text: "❌ Batal" }]],
        resize_keyboard: true,
      },
    });
  }

  if (text === "/start") {
    return bot.sendMessage(
      chatId,
      "✨ *KALL STORE* — _Premium Digital Provider_\nReady stock, kirim otomatis 24/7.",
      {
        parse_mode: "Markdown",
        reply_markup: {
          keyboard: [
            [{ text: "🏷️ List Produk" }, { text: "🎟️ Voucher" }],
            [{ text: "📁 Laporan Stok" }],
          ],
          resize_keyboard: true,
        },
      },
    );
  }

  if (text === "🏷️ List Produk") return await sendKatalog(chatId, 1);

  if (!isNaN(text) && parseInt(text) > 0) {
    const index = parseInt(text) - 1;
    const { data: products } = await supabase
      .from("produk")
      .select("*")
      .order("id", { ascending: true });

    if (products && products[index]) {
      const p = products[index];
      const { data: variants } = await supabase
        .from("varian")
        .select("*")
        .eq("kode_produk", p.kode_produk);

      let vText = `🛍️ *PRODUCT DETAIL*\n──────────────\n*Name:* ${p.nama_produk}\n*Info:* Premium Quality\n──────────────\n\n*AVAILABLE VARIATION:*\n`;
      const vButtons = [];
      if (variants) {
        variants.forEach((v) => {
          const labelStok =
            v.stok > 0
              ? `Rp${v.harga_varian.toLocaleString()} (Stok: ${v.stok})`
              : `*HABIS*`;
          vText += `▫️ ${v.nama_varian} — ${labelStok}\n`;
          vButtons.push([
            {
              text:
                v.stok > 0
                  ? `Select: ${v.nama_varian}`
                  : `❌ ${v.nama_varian} (Habis)`,
              callback_data:
                v.stok > 0 ? `vpay_${v.kode_varian}` : `no_stok_alert`,
            },
          ]);
        });
      }
      bot.sendMessage(chatId, vText, {
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: vButtons },
      });
    }
  }
});

bot.on("callback_query", async (query) => {
  const data = query.data;
  const chatId = query.message.chat.id;
  const messageId = query.message.message_id;

  const renderDetail = async (v, qty) => {
    const total = v.harga_varian * qty;

    // Ambil deskripsi, jika kosong kasih strip atau teks default
    const deskripsi = v.deskripsi_varian || "Tidak ada deskripsi produk.";

    let dText = `🛒 *ORDER CONFIRMATION*\n`;
    dText += `──────────────\n`;
    dText += `*Item* : ${v.produk.nama_produk}\n`;
    dText += `*Type* : ${v.nama_varian}\n`;
    dText += `*Price* : Rp ${v.harga_varian.toLocaleString()}\n`;
    dText += `──────────────\n`;
    dText += `*Info Produk*:\n_${deskripsi}_\n`; // Menampilkan deskripsi varian
    dText += `──────────────\n`;
    dText += `*Quantity* : ${qty}x\n`;
    dText += `*Total* : *Rp ${total.toLocaleString()}*\n`;
    dText += `──────────────\n`;
    dText += `_Status: Menunggu Pembayaran_`;

    await bot
      .editMessageText(dText, {
        chat_id: chatId,
        message_id: messageId,
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [
              { text: "➖", callback_data: `qty_min_${v.kode_varian}` },
              { text: `⚡ ${qty}`, callback_data: "no_func" },
              { text: "➕", callback_data: `qty_plus_${v.kode_varian}` },
            ],
            [
              // Di dalam renderDetail, bagian tombol Buy Now:
              {
                text: "💳 Buy Now (QRIS)",
                callback_data: `pay_p_${v.kode_varian}_${qty}`, // Tambahin qty di sini
              },
              {
                text: "💰 Pay with Saldo",
                callback_data: `buy_s_${v.kode_varian}`,
              },
            ],
            [
              {
                text: "« Back to Options",
                callback_data: `back_to_${v.produk.kode_produk}`,
              },
            ],
          ],
        },
      })
      .catch(() => {});
  };
  if (data.startsWith("listpage_")) {
    await sendKatalog(chatId, parseInt(data.split("_")[1]), messageId);
  } else if (data.startsWith("vpay_")) {
    const { data: v } = await supabase
      .from("varian")
      .select("*, produk(nama_produk, kode_produk)")
      .eq("kode_varian", data.split("_")[1])
      .single();
    if (v) {
      if (v.stok <= 0)
        return bot.answerCallbackQuery(query.id, {
          text: "❌ Stok kosong!",
          show_alert: true,
        });
      userCart[chatId] = 1;
      await renderDetail(v, 1);
    }
  } else if (data.startsWith("qty_")) {
    const [_, act, kodeVarian] = data.split("_");
    const { data: v } = await supabase
      .from("varian")
      .select("*, produk(nama_produk, kode_produk)")
      .eq("kode_varian", kodeVarian)
      .single();
    if (v) {
      if (!userCart[chatId]) userCart[chatId] = 1;
      if (act === "plus") {
        if (userCart[chatId] < v.stok) userCart[chatId]++;
        else
          return bot.answerCallbackQuery(query.id, {
            text: "❌ Stok maksimal!",
            show_alert: true,
          });
      } else if (act === "min" && userCart[chatId] > 1) {
        userCart[chatId]--;
      }
      await renderDetail(v, userCart[chatId]);
    }
  } else if (data.startsWith("back_to_")) {
    const kodeProdukInduk = data.split("_")[2];
    const { data: p } = await supabase
      .from("produk")
      .select("*")
      .eq("kode_produk", kodeProdukInduk)
      .single();
    const { data: variants } = await supabase
      .from("varian")
      .select("*")
      .eq("kode_produk", kodeProdukInduk);
    if (p && variants) {
      let vText = `🛍️ *PRODUCT DETAIL*\n──────────────\n*Name:* ${p.nama_produk}\n──────────────\n\n*AVAILABLE VARIATION:*\n`;
      const vButtons = variants.map((v) => {
        vText += `▫️ ${v.nama_varian} — Rp${v.harga_varian.toLocaleString()} (Stok: ${v.stok})\n`;
        return [
          {
            text: `Select: ${v.nama_varian}`,
            callback_data: `vpay_${v.kode_varian}`,
          },
        ];
      });
      await bot
        .editMessageText(vText, {
          chat_id: chatId,
          message_id: messageId,
          parse_mode: "Markdown",
          reply_markup: { inline_keyboard: vButtons },
        })
        .catch(() => {});
    }
  }

  if (data === "no_stok_alert")
    bot.answerCallbackQuery(query.id, {
      text: "⚠️ Habis terjual!",
      show_alert: true,
    });

  if (data.startsWith("edit_field_")) {
    const field = data.replace("edit_field_", "");
    const state = adminState[chatId];
    if (!state) return;

    // Keyboard Batal untuk proses edit
    const keyboardBatal = {
      reply_markup: {
        keyboard: [[{ text: "❌ Batal" }]],
        resize_keyboard: true,
      },
    };

    if (field === "nama") {
      adminState[chatId].step = "WAITING_NEW_NAME";
      adminState[chatId].mode = "nama";
      bot.sendMessage(
        chatId,
        "Masukkan **Nama Baru** untuk produk ini:",
        keyboardBatal,
      );
    } else if (field === "kode") {
      adminState[chatId].step = "WAITING_NEW_KODE";
      adminState[chatId].mode = "kode";
      bot.sendMessage(chatId, "Masukkan **Kode Produk Baru**:", keyboardBatal);
    } else if (field === "both") {
      adminState[chatId].step = "WAITING_NEW_NAME";
      adminState[chatId].mode = "both";
      bot.sendMessage(
        chatId,
        "Pertama, masukkan **Nama Baru**:",
        keyboardBatal,
      );
    }
    bot.answerCallbackQuery(query.id);
  }

  if (data.startsWith("vaction_")) {
    const action = data.split("_")[1];
    const state = adminState[chatId];
    if (!state) return;

    if (action === "add") {
      adminState[chatId].step = "WAITING_V_ADD_DATA";
      bot.sendMessage(
        chatId,
        "📝 Masukkan data varian baru dengan format:\n\n`Nama|Harga|KodeVarian`\n\nContoh: `1 Bulan|15000|nfx-1bln`",
        {
          parse_mode: "Markdown",
          reply_markup: {
            keyboard: [[{ text: "❌ Batal" }]],
            resize_keyboard: true,
          },
        },
      );
    } else if (action === "edit") {
      // Ambil daftar varian dari produk induk yang dipilih
      const { data: variants } = await supabase
        .from("varian")
        .select("*")
        .eq("kode_produk", state.parent_kode);

      if (!variants || variants.length === 0) {
        return bot.sendMessage(
          chatId,
          "❌ Produk ini belum memiliki varian untuk diedit.",
        );
      }

      let vList =
        "✏️ *[EDIT VARIAN]*\n\nKetik **Kode Varian** yang ingin diubah:\n\n";
      variants.forEach((v) => {
        vList += `▪️ ${v.nama_varian} (\`${v.kode_varian}\`) - Rp${v.harga_varian.toLocaleString()}\n`;
      });

      adminState[chatId].step = "WAITING_V_EDIT_TARGET";
      bot.sendMessage(chatId, vList, {
        parse_mode: "Markdown",
        reply_markup: {
          keyboard: [[{ text: "❌ Batal" }]],
          resize_keyboard: true,
        },
      });
    } else if (action === "del") {
      // Ambil daftar varian untuk dihapus
      const { data: variants } = await supabase
        .from("varian")
        .select("*")
        .eq("kode_produk", state.parent_kode);
      if (!variants || variants.length === 0)
        return bot.sendMessage(chatId, "❌ Produk ini belum punya varian.");

      let vList = "🗑️ *Pilih Kode Varian yang mau dihapus:*\n\n";
      variants.forEach(
        (v) => (vList += `▪️ ${v.nama_varian} (\`${v.kode_varian}\`)\n`),
      );

      adminState[chatId].step = "WAITING_V_DEL_KODE";
      bot.sendMessage(chatId, vList, { parse_mode: "Markdown" });
    }
    bot.answerCallbackQuery(query.id);
  }

  // Handler Pilihan Field Varian yang akan diedit
  if (data.startsWith("ve_field_")) {
    const field = data.replace("ve_field_", "");
    const state = adminState[chatId];
    if (!state) return;

    adminState[chatId].step = "WAITING_V_NEW_VAL";

    let msg = "";
    if (field === "nama") {
      adminState[chatId].v_field = "nama_varian";
      msg = "Masukkan **Nama Varian** baru:";
    } else if (field === "harga") {
      adminState[chatId].v_field = "harga_varian";
      msg = "Masukkan **Harga Varian** baru (Angka saja):";
    } else if (field === "kode") {
      adminState[chatId].v_field = "kode_varian";
      msg = "Masukkan **Kode Varian** baru:";
    } else if (field === "deskripsi") {
      // TAMBAHKAN INI
      adminState[chatId].v_field = "deskripsi_varian";
      msg =
        "Masukkan **Deskripsi Produk** baru:\n\n_Contoh: Netflix Shared, Anti Hold, Garansi Full._";
    }

    bot.sendMessage(chatId, msg, {
      parse_mode: "Markdown",
      reply_markup: {
        keyboard: [[{ text: "❌ Batal" }]],
        resize_keyboard: true,
      },
    });
    bot.answerCallbackQuery(query.id);
  }

  // PAYMENT

  // --- 1. SAAT USER KLIK TOMBOL BELI (QRIS) ---
  if (data.startsWith("pay_p_")) {
    const parts = data.split("_");
    const vKode = parts[2];
    const qty = parseInt(parts[3]) || 1;

    const orderId = `KALL${Date.now()}`;
    try {
      const { data: v } = await supabase
        .from("varian")
        .select("*, produk(*)")
        .eq("kode_varian", vKode)
        .single();
      const totalHarga = v.harga_varian * qty;

      const payment = await createPakasirTransaction(orderId, totalHarga);

      // SIMPAN QTY KE TABEL TRANSAKSI (Penting!)
      // Pastikan tabel 'transaksi' lo punya kolom 'qty', kalau belum ada, tambahin di Supabase (Integer)
      await supabase.from("transaksi").insert({
        order_id: orderId,
        chat_id: chatId,
        kode_varian: vKode,
        amount: totalHarga,
        qty: qty, // <--- Simpan angka qty di sini
        status: "pending",
      });

      const qrString = payment.payment_number.includes("000201")
        ? payment.payment_number.substring(
            payment.payment_number.indexOf("000201"),
          )
        : payment.payment_number;
      const qrBuffer = await generateQRBuffer(qrString);

      await bot.sendPhoto(chatId, qrBuffer, {
        caption: `💸 *TAGIHAN KALL STORE*\n──────────────\n*Produk* : ${v.produk.nama_produk}\n*Varian* : ${v.nama_varian}\n*Total* : Rp ${payment.total_payment.toLocaleString()}\n──────────────\n⚠️ _Scan QRIS di atas. Otomatis kirim akun!_`,
        parse_mode: "Markdown",
      });
    } catch (err) {
      bot.sendMessage(chatId, "❌ Gagal buat QRIS.");
    }
  }

  // PAYMENT

  bot.answerCallbackQuery(query.id).catch(() => {});
});

async function prosesUpdateProduk(chatId) {
  const state = adminState[chatId];
  if (!state) return;

  const updateData = {};
  if (state.new_nama) updateData.nama_produk = state.new_nama;
  if (state.new_kode) updateData.kode_produk = state.new_kode;

  // Eksekusi update ke Supabase
  const { error } = await supabase
    .from("produk")
    .update(updateData)
    .eq("id", state.target_id);

  if (error) {
    console.error("Update Error:", error.message);

    // Membersihkan karakter khusus agar Markdown Telegram tidak error
    const cleanError = error.message.replace(/[_*`[\]]/g, "\\$&");

    let errorMsg = `❌ *Gagal mengupdate produk.*\n\n`;

    if (error.code === "23503") {
      errorMsg += `⚠️ *Masalah Relasi:* Tidak bisa mengubah kode produk karena masih ada varian/stok yang menempel.\n\n*Solusi:* Aktifkan 'CASCADE UPDATE' pada relasi Foreign Key di tabel varian (Dashboard Supabase).`;
    } else if (error.code === "23505") {
      errorMsg += `⚠️ *Kode Duplikat:* Kode \`${state.new_kode}\` sudah digunakan oleh produk lain.`;
    } else {
      errorMsg += `Detail Error: ${cleanError}`;
    }

    // PENTING: Jangan hapus adminState di sini agar tombol Batal tetap berfungsi
    return bot.sendMessage(
      chatId,
      `${errorMsg}\n\nSilakan masukkan kembali data yang benar atau klik **Batal**:`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          keyboard: [[{ text: "❌ Batal" }]],
          resize_keyboard: true,
        },
      },
    );
  }

  // Jika sukses, hapus state dan kembali ke menu utama
  delete adminState[chatId];
  return bot.sendMessage(chatId, "✅ *Produk berhasil diperbarui!*", {
    parse_mode: "Markdown",
    reply_markup: {
      keyboard: [
        [{ text: "🏷️ List Produk" }, { text: "🎟️ Voucher" }],
        [{ text: "📁 Laporan Stok" }],
      ],
      resize_keyboard: true,
    },
  });
}

async function kirimAkunOtomatis(
  chatId,
  kodeVarian,
  orderId,
  rawPaymentData = {},
  qty = 1,
) {
  const toRupiah = (angka) => new Intl.NumberFormat("id-ID").format(angka);
  const cleanKode = kodeVarian.toLowerCase().trim();
  const jumlahBeli = qty;

  console.log(
    `🔍 [DEBUG] Memproses pengiriman untuk varian: ${cleanKode} (Jumlah: ${jumlahBeli})`,
  );

  // 1. AMBIL ID STOK SAJA (Mencegah Race Condition)
  const { data: fetchIds, error: errStok } = await supabase
    .from("stok_detail")
    .select("id")
    .eq("kode_varian", cleanKode)
    .eq("status", "available")
    .order("created_at", { ascending: true })
    .limit(jumlahBeli);

  if (errStok || !fetchIds || fetchIds.length < jumlahBeli) {
    console.log(`❌ [DEBUG] Stok habis mendadak untuk: ${cleanKode}`);
    return bot.sendMessage(
      chatId,
      "⚠️ Pembayaran sukses, tapi stok akun habis. Hubungi @admin_kallstore untuk klaim manual.",
    );
  }

  const idsToUpdate = fetchIds.map((s) => s.id);

  // 2. KUNCI STOK & AMBIL DATA (Update Dulu Baru Kirim)
  // Kita update status jadi 'sold' dan langsung ambil datanya menggunakan .select()
  const { data: listStok, error: errUpdate } = await supabase
    .from("stok_detail")
    .update({
      status: "sold",
      keterangan: `Terjual ke ${chatId} (Order: ${orderId})`,
    })
    .in("id", idsToUpdate)
    .select(); // Fitur sakti: Mengambil data baris yang baru saja di-update

  if (errUpdate || !listStok) {
    console.error("Gagal mengunci stok:", errUpdate);
    return bot.sendMessage(chatId, "❌ Gagal memproses stok. Hubungi Admin.");
  }

  // 3. SUSUN LIST AKUN DARI DATA YANG SUDAH TERKUNCI
  let textAkun = "";
  listStok.forEach((s, index) => {
    // Sesuaikan 'data_akun' dengan nama kolom asli di tabelmu
    textAkun += `${index + 1}. \`${s.data_akun || s.detail_stok}\`\n`;
  });

  const { data: v } = await supabase
    .from("varian")
    .select("nama_varian, harga_varian, kode_produk")
    .eq("kode_varian", cleanKode)
    .maybeSingle();

  const { data: p } = await supabase
    .from("produk")
    .select("nama_produk")
    .eq("kode_produk", v?.kode_produk)
    .maybeSingle();

  const hargaSatuan = v?.harga_varian || 0;
  const fee = rawPaymentData.fee || Math.ceil(hargaSatuan * jumlahBeli * 0.007);
  const totalBayar = rawPaymentData.amount || hargaSatuan * jumlahBeli + fee;

  const tgl = new Date().toLocaleDateString("id-ID", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
  const jam = new Date().toLocaleTimeString("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
  });

  // --- PERBAIKAN 3: TAMPILKAN textAkun DI STRUK ---
  const msgStruk = `╭────〔 TRANSAKSI SUKSES 〕─
  
┊・Pay ID : ${orderId.replace("KALL", "")}
┊・Kode Unik : ${orderId}
┊・Nama Produk : ${p?.nama_produk?.toUpperCase() || "DIGITAL PRODUCT"}
┊・Nama Variasi : ${v?.nama_varian || cleanKode}
┊・ID Buyer : ${chatId}
┊・Nomor Buyer : ${chatId}
┊・Jumlah Beli : ${jumlahBeli}
┊・Berhasil Dipenuhi : ${listStok.length} akun
┊・Harga Satuan : ${toRupiah(hargaSatuan)}
┊・Fee : ${toRupiah(fee)}
┊・Total Dibayar : ${toRupiah(totalBayar)}
┊・Methode Pay : QRIS auto
┊・Tanggal/Jam : ${tgl} pukul ${jam}
╰┈┈┈┈┈┈┈┈
〔 *PRODUCT DETAIL* 〕
${textAkun}`; // <--- Pake variabel textAkun hasil looping

  const msgInstruksi = `〔 *INSTRUKSI & GARANSI* 〕\n\n${listStok[0].instruksi || "Garansi aktif."}\n\n_Terima kasih telah berbelanja!_`;

  try {
    await bot.sendMessage(chatId, msgStruk, { parse_mode: "Markdown" });
    await bot.sendMessage(chatId, msgInstruksi, { parse_mode: "Markdown" });

    // --- REFRESH STOK BERKAITAN (TARGETED) ---
    // Hanya mengupdate stok untuk varian yang baru saja dibeli
    const { count: currentStok } = await supabase
      .from("stok_detail")
      .select("*", { count: "exact", head: true })
      .eq("kode_varian", kodeVarian) // Hanya varian ini
      .eq("status", "available");

    await supabase
      .from("varian")
      .update({ stok: currentStok || 0 })
      .eq("kode_varian", cleanKode);

    // 3. --- NOTIFIKASI KE ADMIN (Tambahkan di sini) ---
    const ADMIN_LOG_GROUP = "-5237453936"; // Ganti dengan ID Grup Admin
    const msgLog =
      `🔔 *NOTIFIKASI PENJUALAN KALL STORE*\n` +
      `────────────────────\n` +
      `📦 *Produk:* ${p?.nama_produk || "Produk"}\n` +
      `🔹 *Varian:* ${v?.nama_varian || cleanKode}\n` +
      `🛒 *Jumlah:* ${jumlahBeli} unit\n` +
      `💰 *Total:* Rp ${toRupiah(totalBayar)}\n` +
      `👤 *Buyer:* ${chatId}\n` +
      `🆔 *Order:* \`${orderId}\`\n` +
      `📉 *Sisa Stok:* ${currentStok}\n` +
      `────────────────────`;

    await bot
      .sendMessage(ADMIN_LOG_GROUP, msgLog, { parse_mode: "Markdown" })
      .catch((e) => console.log("Gagal kirim log:", e.message));

    console.log(`[SYSTEM] Stok untuk ${cleanKode} diperbarui: ${currentStok}`);
  } catch (err) {
    await bot.sendMessage(chatId, msgStruk.replace(/[*_`\[\]()]/g, ""));
    await bot.sendMessage(chatId, msgInstruksi.replace(/[*_`\[\]()]/g, ""));
  }
}

console.log("🚀 KALL STORE SYSTEM READY");

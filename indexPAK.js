require("dotenv").config();
const TelegramBot = require("node-telegram-bot-api");
const { createClient } = require("@supabase/supabase-js");

// Pakai kurung kurawal { Pakasir }
const { Pakasir } = require("pakasir-sdk");
const QRCode = require("qrcode");

// Wajib pakai slug dan apikey sesuai dokumentasi
const pakasir = new Pakasir({
  slug: process.env.PAKASIR_PROJECT_SLUG, // Tambahkan ini di file .env kamu!
  apikey: process.env.PAKASIR_API_KEY, // Tambahkan ini di file .env kamu!
});

async function generateQRBuffer(qrString) {
  return await QRCode.toBuffer(qrString);
}

const bot = new TelegramBot(process.env.BOT_TOKEN, { polling: true });
const supabase = createClient(process.env.SB_URL, process.env.SB_KEY);

// ID Admin
const ADMIN_IDS = [6113803799];
const isAdmin = (id) => ADMIN_IDS.includes(id);

// State & Cart
const adminState = {};
const userCart = {};

// Pusat Data Perintah Admin (Ubah/Tambah di sini saja!)
const DAFTAR_PERINTAH_ADMIN = [
  {
    cmd: "/addp",
    desc: "Tambah produk utama baru",
    kategori: "📦 MANAJEMEN PRODUK",
  },
  {
    cmd: "/editp",
    desc: "Ubah nama/kode produk",
    kategori: "📦 MANAJEMEN PRODUK",
  },
  { cmd: "/remp", desc: "Hapus produk", kategori: "📦 MANAJEMEN PRODUK" },
  {
    cmd: "/varian",
    desc: "Kelola varian & harga produk",
    kategori: "📦 MANAJEMEN PRODUK",
  },
  {
    cmd: "/addstok",
    desc: "Tambah stok sekaligus banyak (bulk)",
    kategori: "🛒 MANAJEMEN STOK",
  },
  {
    cmd: "/managestok",
    desc: "Kelola isi stok satuan (Edit/Hapus ID)",
    kategori: "🛒 MANAJEMEN STOK",
  },
  {
    cmd: "/take",
    desc: "Ambil stok gratis (Interaktif / Instan)",
    kategori: "🛒 MANAJEMEN STOK",
  },
  {
    cmd: "/bc",
    desc: "Broadcast pesan ke semua pengguna bot",
    kategori: "📢 FITUR LAINNYA",
  },
  {
    cmd: "/cancel",
    desc: "Membatalkan proses input yang berjalan",
    kategori: "📢 FITUR LAINNYA",
  },
];

async function sendKatalog(chatId, page = 1, messageId = null) {
  const limit = 5;
  const offset = (page - 1) * limit;

  // PERBAIKAN 1: Tarik tabel produk SEKALIGUS nempel sama tabel varian (Join Query)
  const {
    data: products,
    count,
    error,
  } = await supabase
    .from("produk")
    .select("*, varian(stok)", { count: "exact" }) // <-- Cuma 1 baris ini rahasianya!
    .order("nama_produk", { ascending: true })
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

    // PERBAIKAN 2: Nggak perlu query "await supabase" lagi di dalam perulangan ini.
    // Datanya udah ditarik sama query di atas, tinggal kita jumlahin aja stoknya!
    const totalStok = p.varian
      ? p.varian.reduce((acc, curr) => acc + (curr.stok || 0), 0)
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
    await bot
      .editMessageText(caption, {
        chat_id: chatId,
        message_id: messageId,
        parse_mode: "Markdown",
        reply_markup: { inline_keyboard: inlineButtons },
      })
      .catch(() => {});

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

// ==========================================
// MODULE ADMIN KALL STORE (REFACTORED)
// ==========================================
async function prosesInputAdmin(chatId, text, state) {
  const cancelAdmin = (id) => delete adminState[id];
  const targetText = text.trim().toLowerCase();

  switch (state.step) {
    // --- 1. TAMBAH PRODUK ---
    case "WAITING_NAME":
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

    case "WAITING_KODE":
      const kode_produk = targetText.replace(/\s+/g, "-");
      const { error: errAdd } = await supabase
        .from("produk")
        .insert([{ nama_produk: state.nama_produk, kode_produk }]);
      if (errAdd)
        return bot.sendMessage(
          chatId,
          `❌ *Gagal!* Kode \`${kode_produk}\` sudah digunakan. Masukkan yang lain:`,
          { parse_mode: "Markdown" },
        );

      cancelAdmin(chatId);
      return bot.sendMessage(
        chatId,
        `✨ *BERHASIL!*\nProduk *${state.nama_produk}* telah aktif.`,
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

    // --- 2. HAPUS PRODUK ---
    case "WAITING_REMOVE_KODE":
      const { data: checkRem } = await supabase
        .from("produk")
        .select("kode_produk")
        .eq("kode_produk", targetText)
        .single();
      if (!checkRem)
        return bot.sendMessage(
          chatId,
          `❌ Kode \`${targetText}\` tidak ditemukan.`,
          { parse_mode: "Markdown" },
        );

      await supabase.from("produk").delete().eq("kode_produk", targetText);
      cancelAdmin(chatId);
      return bot.sendMessage(
        chatId,
        `✅ Produk \`${targetText}\` berhasil dihapus!`,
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

    // --- 3. EDIT PRODUK ---
    case "WAITING_EDIT_TARGET":
      const { data: checkEd, error: fetchErr } = await supabase
        .from("produk")
        .select("*")
        .eq("kode_produk", targetText)
        .single();
      if (!checkEd || fetchErr)
        return bot.sendMessage(chatId, `❌ Kode tidak ditemukan.`);

      adminState[chatId].target_id = checkEd.id;
      adminState[chatId].step = "CHOOSE_EDIT_FIELD";
      return bot.sendMessage(
        chatId,
        `📦 *Produk:* ${checkEd.nama_produk}\n🔑 *Kode:* \`${checkEd.kode_produk}\`\n\nApa yang ingin diubah?`,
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

    case "WAITING_NEW_NAME":
      adminState[chatId].new_nama = text.trim();
      if (state.mode === "both") {
        adminState[chatId].step = "WAITING_NEW_KODE";
        return bot.sendMessage(
          chatId,
          "Sip! Sekarang masukkan **Kode Produk Baru**:",
        );
      }
      return prosesUpdateProduk(chatId);

    case "WAITING_NEW_KODE":
      adminState[chatId].new_kode = targetText.replace(/\s+/g, "-");
      return prosesUpdateProduk(chatId);

    // --- 4. KELOLA VARIAN ---
    case "WAITING_VARIAN_TARGET":
      const { data: checkVar } = await supabase
        .from("produk")
        .select("*")
        .eq("kode_produk", targetText)
        .single();
      if (!checkVar)
        return bot.sendMessage(chatId, "❌ Kode produk tidak ditemukan.");

      adminState[chatId].parent_kode = targetText;
      adminState[chatId].step = "CHOOSE_VARIAN_ACTION";
      return bot.sendMessage(
        chatId,
        `📦 *Produk:* ${checkVar.nama_produk}\nApa yang ingin kamu lakukan?`,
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

    case "WAITING_V_ADD_DATA":
      const parts = text.split("|");
      if (parts.length < 3)
        return bot.sendMessage(
          chatId,
          "⚠️ Format salah! Gunakan: `Nama|Harga|KodeVarian`",
          { parse_mode: "Markdown" },
        );

      const [nama, harga, kodeVarian] = parts.map((p) => p.trim());
      const { error: errVAdd } = await supabase.from("varian").insert([
        {
          kode_produk: state.parent_kode,
          nama_varian: nama,
          harga_varian: parseInt(harga),
          kode_varian: kodeVarian.toLowerCase(),
          stok: 0,
        },
      ]);
      if (errVAdd)
        return bot.sendMessage(
          chatId,
          "❌ Gagal! Kode varian mungkin sudah ada.",
        );

      cancelAdmin(chatId);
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

    case "WAITING_V_EDIT_TARGET":
      const { data: vCheck } = await supabase
        .from("varian")
        .select("*")
        .eq("kode_varian", targetText)
        .single();
      if (!vCheck)
        return bot.sendMessage(chatId, "❌ Kode varian tidak ditemukan.");

      adminState[chatId].v_target_id = vCheck.id;
      adminState[chatId].step = "CHOOSE_V_EDIT_FIELD";
      return bot.sendMessage(
        chatId,
        `🔹 *Varian:* ${vCheck.nama_varian}\n💰 *Harga:* Rp${vCheck.harga_varian.toLocaleString()}\n\nApa yang ingin diubah?`,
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
              ],
              [{ text: "🔑 Kode Varian", callback_data: "ve_field_kode" }],
            ],
          },
        },
      );

    case "WAITING_V_NEW_VAL":
      let updateData = {};
      if (state.v_field === "nama_varian") updateData.nama_varian = text.trim();
      if (state.v_field === "deskripsi_varian")
        updateData.deskripsi_varian = text.trim();
      if (state.v_field === "harga_varian")
        updateData.harga_varian = parseInt(text.trim().replace(/[^0-9]/g, ""));
      if (state.v_field === "kode_varian")
        updateData.kode_varian = targetText.replace(/\s+/g, "-");

      await supabase
        .from("varian")
        .update(updateData)
        .eq("id", state.v_target_id);
      cancelAdmin(chatId);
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

    case "WAITING_V_DEL_KODE":
      await supabase.from("varian").delete().eq("kode_varian", targetText);
      cancelAdmin(chatId);
      return bot.sendMessage(
        chatId,
        `✅ Varian \`${targetText}\` berhasil dihapus!`,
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

    // --- 5. TAMBAH STOK BULK ---
    case "WAITING_STOK_PRODUCT":
      const { data: variants } = await supabase
        .from("varian")
        .select("*")
        .eq("kode_produk", targetText)
        .order("nama_varian", { ascending: true });
      if (!variants || variants.length === 0)
        return bot.sendMessage(chatId, "❌ Produk gapunya varian.");

      adminState[chatId].step = "WAITING_STOK_VARIAN";
      let vList = "📥 Pilih **Kode Varian**:\n";
      variants.forEach(
        (v) => (vList += `\n- ${v.nama_varian} (\`${v.kode_varian}\`)`),
      );
      return bot.sendMessage(chatId, vList, { parse_mode: "Markdown" });

    case "WAITING_STOK_VARIAN":
      adminState[chatId].target_v_kode = targetText;
      adminState[chatId].step = "WAITING_ACCOUNTS_BULK";
      return bot.sendMessage(
        chatId,
        "📧 *Kirim Daftar Akun (Bulk):*\n\n_Pisahkan antar akun dengan baris baru (Enter)_",
        { parse_mode: "Markdown" },
      );

    case "WAITING_ACCOUNTS_BULK":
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
        "📝 *Kirim Instruksi & Garansi:*\n_Otomatis dipakai untuk semua akun di atas._",
        { parse_mode: "Markdown" },
      );

    case "WAITING_SINGLE_INSTRUCTION":
    case "SINGLE_INSTRUCTION":
      const dataToInsert = state.temp_accounts.map((acc) => ({
        kode_varian: state.target_v_kode,
        data_akun: acc,
        instruksi: text,
        status: "available",
      }));

      await supabase.from("stok_detail").insert(dataToInsert);

      const { count: currentStok } = await supabase
        .from("stok_detail")
        .select("*", { count: "exact", head: true })
        .eq("kode_varian", state.target_v_kode)
        .eq("status", "available");
      await supabase
        .from("varian")
        .update({ stok: currentStok || 0 })
        .eq("kode_varian", state.target_v_kode);

      cancelAdmin(chatId);
      return bot.sendMessage(
        chatId,
        `✅ Berhasil menambah *${dataToInsert.length}* akun!\nStok varian telah disinkronkan.`,
        {
          parse_mode: "Markdown",
          reply_markup: {
            keyboard: [[{ text: "🏷️ List Produk" }]],
            resize_keyboard: true,
          },
        },
      );

    // --- 6. MANAGE STOK SATUAN (TAMBAH, EDIT, HAPUS) ---
    case "WAITING_MANAGE_STOK_KODE":
      const { data: vInfo } = await supabase
        .from("varian")
        .select("*")
        .eq("kode_varian", targetText)
        .single();
      if (!vInfo)
        return bot.sendMessage(chatId, "❌ Kode varian tidak ditemukan.");

      adminState[chatId].target_v_kode = targetText;
      adminState[chatId].step = "CHOOSE_STOK_ACTION";

      // Tarik daftar stok yang available
      const { data: listStokMan } = await supabase
        .from("stok_detail")
        .select("id, data_akun")
        .eq("kode_varian", targetText)
        .eq("status", "available")
        .order("id", { ascending: true });

      let txtStok = `📦 *Varian:* ${vInfo.nama_varian}\nTotal Stok Tersedia: ${listStokMan ? listStokMan.length : 0}\n\n`;
      if (listStokMan && listStokMan.length > 0) {
        listStokMan.forEach((st, idx) => {
          txtStok += `${idx + 1}. [ID: \`${st.id}\`] ${st.data_akun}\n`;
        });
      }

      return bot.sendMessage(chatId, txtStok + "\n*Pilih aksi di bawah ini:*", {
        parse_mode: "Markdown",
        reply_markup: {
          inline_keyboard: [
            [{ text: "➕ Tambah (1 Akun)", callback_data: "stok_add" }],
            [
              { text: "✏️ Edit via ID", callback_data: "stok_edit" },
              { text: "🗑️ Hapus via ID", callback_data: "stok_del" },
            ],
          ],
        },
      });

    case "WAITING_STOK_ADD_DATA":
      await supabase.from("stok_detail").insert([
        {
          kode_varian: state.target_v_kode,
          data_akun: text,
          instruksi: "Garansi aktif.",
          status: "available",
        },
      ]);
      const { count: cAdd } = await supabase
        .from("stok_detail")
        .select("*", { count: "exact", head: true })
        .eq("kode_varian", state.target_v_kode)
        .eq("status", "available");
      await supabase
        .from("varian")
        .update({ stok: cAdd || 0 })
        .eq("kode_varian", state.target_v_kode);
      cancelAdmin(chatId);
      return bot.sendMessage(
        chatId,
        "✅ Stok berhasil ditambahkan!\nKatalog telah diperbarui.",
        {
          reply_markup: {
            keyboard: [[{ text: "🏷️ List Produk" }]],
            resize_keyboard: true,
          },
        },
      );

    case "WAITING_STOK_EDIT_ID":
      adminState[chatId].target_stok_id = text.trim();
      adminState[chatId].step = "WAITING_STOK_EDIT_VAL";
      return bot.sendMessage(
        chatId,
        "📝 Masukkan **Data Akun Baru** untuk ID tersebut:",
        {
          parse_mode: "Markdown",
          reply_markup: {
            keyboard: [[{ text: "❌ Batal" }]],
            resize_keyboard: true,
          },
        },
      );

    case "WAITING_STOK_EDIT_VAL":
      await supabase
        .from("stok_detail")
        .update({ data_akun: text })
        .eq("id", state.target_stok_id);
      cancelAdmin(chatId);
      return bot.sendMessage(chatId, "✅ Data akun berhasil diupdate!", {
        reply_markup: {
          keyboard: [[{ text: "🏷️ List Produk" }]],
          resize_keyboard: true,
        },
      });

    case "WAITING_STOK_DEL_ID":
      await supabase.from("stok_detail").delete().eq("id", text.trim());
      const { count: cDel } = await supabase
        .from("stok_detail")
        .select("*", { count: "exact", head: true })
        .eq("kode_varian", state.target_v_kode)
        .eq("status", "available");
      await supabase
        .from("varian")
        .update({ stok: cDel || 0 })
        .eq("kode_varian", state.target_v_kode);
      cancelAdmin(chatId);
      return bot.sendMessage(
        chatId,
        "✅ Stok berhasil dihapus!\nKatalog telah diperbarui.",
        {
          reply_markup: {
            keyboard: [[{ text: "🏷️ List Produk" }]],
            resize_keyboard: true,
          },
        },
      );

    // --- AMBIL STOK INTERAKTIF ---
    case "WAITING_TAKE_QTY":
      const qty = parseInt(text);
      if (isNaN(qty) || qty <= 0) {
        return bot.sendMessage(chatId, "⚠️ Masukkan angka yang valid!");
      }

      // Hapus state agar tidak nyangkut
      delete adminState[chatId];

      // Panggil fungsi eksekusi
      return eksekusiAmbilStok(chatId, state.v_kode, qty);
  }
}

bot.on("message", async (msg) => {
  const text = msg.text;
  const chatId = msg.chat.id;

  // Tombol dasar untuk user biasa
  const baseButtons = [
    "🏷️ List Produk",
    "🎟️ Voucher",
    "📁 Laporan Stok",
    "/start",
    "/cancel",
    "❌ Batal",
  ];

  // Otomatis mengambil semua properti 'cmd' dari DAFTAR_PERINTAH_ADMIN
  const adminCmds = DAFTAR_PERINTAH_ADMIN.map((item) => item.cmd);

  // Menggabungkan tombol user + perintah admin secara otomatis
  const menuButtons = [...baseButtons, ...adminCmds];

  const cancelAdmin = (id) => delete adminState[id];

  if (adminState[chatId] && isAdmin(chatId)) {
    if (
      text === "❌ Batal" ||
      text === "❌ Batal Tambah Produk" ||
      text === "/cancel" ||
      menuButtons.includes(text)
    ) {
      delete adminState[chatId];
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

    // Panggil Router Admin yang baru kita buat!
    const state = adminState[chatId];
    return prosesInputAdmin(chatId, text, state);
  }

  // --- MENU ADMIN COMMANDS ---

  // --- MENU BANTUAN ADMIN OTOMATIS (DYNAMIC GENERATOR) ---
  if (
    (text === "/admin" || text === "/menuadmin" || text === "/help") &&
    isAdmin(chatId)
  ) {
    let helpText = `🛠️ *PUSAT KENDALI ADMIN KALL STORE* 🛠️\n\n`;
    helpText += `Berikut adalah daftar perintah yang aktif saat ini:\n\n`;

    // Grouping perintah berdasarkan kategori secara otomatis
    const kategoriUnik = [
      ...new Set(DAFTAR_PERINTAH_ADMIN.map((item) => item.kategori)),
    ];

    kategoriUnik.forEach((kategori) => {
      helpText += `*${kategori}*\n`;
      // Ambil perintah yang termasuk dalam kategori ini
      const cmdDiKategori = DAFTAR_PERINTAH_ADMIN.filter(
        (item) => item.kategori === kategori,
      );

      cmdDiKategori.forEach((p) => {
        const contohArgumen =
          p.cmd === "/bc"
            ? " [pesan]"
            : p.cmd === "/take"
              ? " [kode] [jumlah]"
              : "";
        helpText += `• \`${p.cmd}${contohArgumen}\` - ${p.desc}\n`;
      });
      helpText += `\n`;
    });

    helpText += `_💡 Tips: Jika bot terasa nyangkut saat kamu menginput sesuatu, ketik /cancel untuk mereset sesi admin kamu._`;

    return bot.sendMessage(chatId, helpText, { parse_mode: "Markdown" });
  }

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

  if (text === "/remp" && isAdmin(chatId)) {
    const { data: products } = await supabase
      .from("produk")
      .select("*")
      .order("nama_produk", { ascending: true });
    if (!products || products.length === 0)
      return bot.sendMessage(chatId, "📭 Belum ada produk di database.");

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

  if (text === "/editp" && isAdmin(chatId)) {
    const { data: products } = await supabase
      .from("produk")
      .select("*")
      .order("nama_produk", { ascending: true });
    if (!products || products.length === 0)
      return bot.sendMessage(chatId, "📭 Belum ada produk untuk diedit.");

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

  if (text === "/addstok" && isAdmin(chatId)) {
    const { data: products } = await supabase
      .from("produk")
      .select("*")
      .order("nama_produk", { ascending: true });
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

  if (text === "/varian" && isAdmin(chatId)) {
    const { data: products } = await supabase
      .from("produk")
      .select("*")
      .order("nama_produk", { ascending: true });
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

  if (text === "/managestok" && isAdmin(chatId)) {
    const { data: variants } = await supabase
      .from("varian")
      .select("kode_varian, nama_varian, produk(nama_produk)");
    if (!variants || variants.length === 0)
      return bot.sendMessage(chatId, "📭 Belum ada varian produk.");

    let listText =
      "⚙️ *[MANAGE ISI STOK]*\n\nSilakan pilih **Kode Varian** yang ingin diedit isinya:\n\n";
    variants.forEach((v, i) => {
      listText += `${i + 1}. ${v.produk?.nama_produk} - ${v.nama_varian} (\`${v.kode_varian}\`)\n`;
    });

    adminState[chatId] = { step: "WAITING_MANAGE_STOK_KODE" };
    return bot.sendMessage(chatId, listText, {
      parse_mode: "Markdown",
      reply_markup: {
        keyboard: [[{ text: "❌ Batal" }]],
        resize_keyboard: true,
      },
    });
  }

  // --- AMBIL STOK MANUAL OLEH ADMIN (FREE) ---
  if (text && text.startsWith("/take") && isAdmin(chatId)) {
    const parts = text.split(" ");

    // JIKA ADMIN HAFAL KODE (Jalur Cepat: /take nfx-ind 1)
    if (parts.length >= 2) {
      const kodeVarian = parts[1].trim().toLowerCase();
      const qty = parseInt(parts[2]) || 1;
      return eksekusiAmbilStok(chatId, kodeVarian, qty); // Kita pindah logikanya ke fungsi terpisah agar rapi
    }

    // JIKA ADMIN LUPA KODE (Jalur Tombol Interaktif)
    const { data: variants } = await supabase
      .from("varian")
      .select("kode_varian, nama_varian, stok, produk(nama_produk)")
      .gt("stok", 0); // Hanya tampilkan yang stoknya lebih dari 0

    if (!variants || variants.length === 0) {
      return bot.sendMessage(chatId, "📭 Semua stok sedang kosong.");
    }

    let listText =
      "🎁 *[AMBIL STOK MANUAL]*\n\nPilih varian yang ingin diambil:\n";
    const inlineButtons = [];

    // Buat tombol untuk setiap varian
    variants.forEach((v) => {
      inlineButtons.push([
        {
          text: `${v.produk?.nama_produk} - ${v.nama_varian} (Sisa: ${v.stok})`,
          callback_data: `take_choose_${v.kode_varian}`,
        },
      ]);
    });

    return bot.sendMessage(chatId, listText, {
      parse_mode: "Markdown",
      reply_markup: { inline_keyboard: inlineButtons },
    });
  }

  // --- LOGIKA ADMIN: BROADCAST (/bc) ---
  if (text && text.startsWith("/bc ") && isAdmin(chatId)) {
    const pesanBroadcast = text.substring(4); // Mengambil teks setelah spasi '/bc '

    // Tarik semua data chat_id dari database
    const { data: users, error } = await supabase
      .from("pengguna")
      .select("chat_id");

    if (error || !users || users.length === 0) {
      return bot.sendMessage(
        chatId,
        "📭 Belum ada user yang terdaftar buat di-broadcast.",
      );
    }

    // Kasih notif ke admin kalau proses lagi jalan
    bot.sendMessage(
      chatId,
      `🚀 *Mulai nge-gas broadcast ke ${users.length} user...*\nMohon tunggu bentar, jangan dispam.`,
      { parse_mode: "Markdown" },
    );

    let sukses = 0;
    let gagal = 0;

    // Looping ngirim pesan ke masing-masing user
    for (const user of users) {
      try {
        await bot.sendMessage(user.chat_id, pesanBroadcast, {
          parse_mode: "Markdown",
        });
        sukses++;
      } catch (err) {
        // Kalau gagal (misal user nge-block bot lu)
        gagal++;
      }

      // DELAY 50ms: Biar bot lu aman dari limit spam Telegram
      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    // Report hasil akhir ke admin
    return bot.sendMessage(
      chatId,
      `✅ *BROADCAST SELESAI!*\n\n📈 *Report:*\n- Sukses terkirim: ${sukses} user\n- Gagal (Bot diblock dll): ${gagal} user`,
      { parse_mode: "Markdown" },
    );
  }

  // --- MENU USER COMMANDS ---
  if (text === "/start") {
    await supabase.from("pengguna").upsert([{ chat_id: chatId }]);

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
      .order("nama_produk", { ascending: true });

    if (products && products[index]) {
      const p = products[index];
      const { data: variants } = await supabase
        .from("varian")
        .select("*")
        .eq("kode_produk", p.kode_produk)
        .order("nama_varian", { ascending: true });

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
    const deskripsi = v.deskripsi_varian || "Tidak ada deskripsi produk.";

    let dText = `🛒 *ORDER CONFIRMATION*\n`;
    dText += `──────────────\n*Item* : ${v.produk.nama_produk}\n*Type* : ${v.nama_varian}\n*Price* : Rp ${v.harga_varian.toLocaleString()}\n──────────────\n*Info Produk*:\n_${deskripsi}_\n──────────────\n*Quantity* : ${qty}x\n*Total* : *Rp ${total.toLocaleString()}*\n──────────────\n_Status: Menunggu Pembayaran_`;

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
              {
                text: "💳 Buy Now (QRIS)",
                callback_data: `pay_p_${v.kode_varian}_${qty}`,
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
      .eq("kode_produk", kodeProdukInduk)
      .order("nama_varian", { ascending: true });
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
      const { data: variants } = await supabase
        .from("varian")
        .select("*")
        .eq("kode_produk", state.parent_kode)
        .order("nama_varian", { ascending: true });
      if (!variants || variants.length === 0)
        return bot.sendMessage(
          chatId,
          "❌ Produk ini belum memiliki varian untuk diedit.",
        );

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
      const { data: variants } = await supabase
        .from("varian")
        .select("*")
        .eq("kode_produk", state.parent_kode)
        .order("nama_varian", { ascending: true });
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

  if (data.startsWith("stok_")) {
    const action = data.split("_")[1];
    const state = adminState[chatId];
    if (!state)
      return bot.answerCallbackQuery(query.id, {
        text: "Sesi habis, ulangi perintah.",
      });

    if (action === "add") {
      adminState[chatId].step = "WAITING_STOK_ADD_DATA";
      bot.sendMessage(
        chatId,
        "📝 Masukkan **1 Data Akun** baru:\n\n_(Hanya 1 akun, jika ingin banyak gunakan /addstok)_",
        {
          parse_mode: "Markdown",
          reply_markup: {
            keyboard: [[{ text: "❌ Batal" }]],
            resize_keyboard: true,
          },
        },
      );
    } else if (action === "edit") {
      adminState[chatId].step = "WAITING_STOK_EDIT_ID";
      bot.sendMessage(
        chatId,
        "✏️ Masukkan **ID Stok** yang ingin diedit:\n_(Ketik angka ID yang ada di dalam kurung siku, misal: 25)_",
        {
          parse_mode: "Markdown",
          reply_markup: {
            keyboard: [[{ text: "❌ Batal" }]],
            resize_keyboard: true,
          },
        },
      );
    } else if (action === "del") {
      adminState[chatId].step = "WAITING_STOK_DEL_ID";
      bot.sendMessage(
        chatId,
        "🗑️ Masukkan **ID Stok** yang ingin dihapus:\n_(Ketik angka ID saja)_",
        {
          parse_mode: "Markdown",
          reply_markup: {
            keyboard: [[{ text: "❌ Batal" }]],
            resize_keyboard: true,
          },
        },
      );
    }
    bot.answerCallbackQuery(query.id);
  }

  // Menangkap klik tombol dari menu /take
  if (data.startsWith("take_choose_")) {
    const kodeVarian = data.replace("take_choose_", "");

    // Masukkan ke state admin untuk minta jumlah yang mau diambil
    adminState[chatId] = {
      step: "WAITING_TAKE_QTY",
      v_kode: kodeVarian,
    };

    bot.sendMessage(
      chatId,
      `Berapa jumlah akun untuk \`${kodeVarian}\` yang ingin diambil? \n_(Ketik angkanya saja, misal: 1)_`,
      {
        parse_mode: "Markdown",
        reply_markup: {
          keyboard: [[{ text: "❌ Batal" }]],
          resize_keyboard: true,
        },
      },
    );
    bot.answerCallbackQuery(query.id);
  }

  // --- PEMBAYARAN VIA SDK PAKASIR (POLLING) ---
  // --- PEMBAYARAN VIA SDK PAKASIR (SISTEM BOOKING & AUTO-EXPIRED) ---
  if (data.startsWith("pay_p_")) {
    const parts = data.split("_");
    const vKode = parts[2];
    const qty = parseInt(parts[3]) || 1;
    const orderId = `KALL${Date.now()}`;

    try {
      // 1. Ambil Data (Gabung Varian & Produk untuk hindari double query)
      const { data: v } = await supabase
        .from("varian")
        .select("nama_varian, harga_varian, kode_produk, produk(nama_produk)")
        .eq("kode_varian", vKode)
        .single();

      const totalHarga = v.harga_varian * qty;
      const namaProduk = v.produk?.nama_produk || "Produk";

      // 2. ANTI OVERSELLING: BOOKING STOK DULUAN
      const { data: fetchIds, error: errStok } = await supabase
        .from("stok_detail")
        .select("id")
        .eq("kode_varian", vKode)
        .eq("status", "available")
        .order("created_at", { ascending: true })
        .limit(qty);

      if (errStok || !fetchIds || fetchIds.length < qty) {
        return bot.answerCallbackQuery(query.id, {
          text: "⚠️ Maaf, stok habis atau sedang dipesan orang lain. Coba beberapa saat lagi.",
          show_alert: true,
        });
      }

      const idsToBook = fetchIds.map((s) => s.id);

      // Kunci stok (Ubah jadi 'booked' dan tandai dengan orderId)
      await supabase
        .from("stok_detail")
        .update({ status: "booked", keterangan: orderId })
        .in("id", idsToBook);

      // Sinkronisasi Katalog: Kurangi stok yang tampil agar tidak di-klik orang lain
      const { count: currentStok } = await supabase
        .from("stok_detail")
        .select("*", { count: "exact", head: true })
        .eq("kode_varian", vKode)
        .eq("status", "available");
      await supabase
        .from("varian")
        .update({ stok: currentStok || 0 })
        .eq("kode_varian", vKode);

      // 3. BUAT TRANSAKSI PAKASIR & KIRIM QRIS
      const payment = await pakasir.createPayment("qris", orderId, totalHarga);

      const feePakasir = payment.fee;
      const totalBayar = payment.total_payment;

      await supabase.from("transaksi").insert({
        order_id: orderId,
        chat_id: chatId,
        kode_varian: vKode,
        amount: totalBayar,
        qty: qty,
        status: "pending",
      });

      const qrString = payment.payment_number;
      const cleanQrString = qrString.includes("000201")
        ? qrString.substring(qrString.indexOf("000201"))
        : qrString;
      const qrBuffer = await generateQRBuffer(cleanQrString);

      const msgQris = await bot.sendPhoto(chatId, qrBuffer, {
        caption:
          `💸 *TAGIHAN KALL STORE*\n──────────────\n` +
          `*Produk* : ${namaProduk}\n` +
          `*Varian* : ${v.nama_varian}\n` +
          `*Harga* : Rp ${v.harga_varian.toLocaleString()}\n` +
          `*Fee QRIS* : Rp ${feePakasir.toLocaleString()}\n` + // Menampilkan fee dari Pakasir
          `──────────────\n` +
          `*Total Bayar* : *Rp ${totalBayar.toLocaleString()}*\n` + // Menampilkan total akhir
          `──────────────\n` +
          `⚠️ _Silakan bayar sesuai nominal di atas agar akun otomatis terkirim!_`,
        parse_mode: "Markdown",
      });

      // 4. CEK STATUS SUKSES/DIBATALKAN PAKAI SDK
      pakasir.watchPayment(orderId, totalHarga, {
        interval: 5000,
        timeout: 300000, // Biarkan ini sebagai batas maksimal polling SDK-nya
        onStatusChange: async (checkOrder) => {
          if (checkOrder.status === "completed") {
            pakasir.stopWatch(orderId, totalHarga);

            // Double check ke DB
            const { data: trx } = await supabase
              .from("transaksi")
              .select("status")
              .eq("order_id", orderId)
              .single();
            if (trx && trx.status === "completed") return;

            // Update status transaksi jadi sukses
            await supabase
              .from("transaksi")
              .update({ status: "completed" })
              .eq("order_id", orderId);
            bot.deleteMessage(chatId, msgQris.message_id).catch(() => {});

            // Lanjut ke pengiriman akun
            await kirimAkunOtomatis(chatId, vKode, orderId, checkOrder, qty);
          }
        },
        onError: (error) => console.error("Watch Error:", error.message),
      });

      // ==========================================
      // 5. BOM WAKTU MANUAL (PENGGANTI TIMEOUT SDK)
      // ==========================================
      const WAKTU_EXPIRED = 300000; // <--- UBAH JADI 60000 (1 Menit) BUAT NGETES. Nanti kembalikan ke 600000 (10 Menit).

      setTimeout(async () => {
        // Cek dulu, jangan-jangan udah dibayar di detik-detik terakhir
        const { data: trx } = await supabase
          .from("transaksi")
          .select("status")
          .eq("order_id", orderId)
          .single();

        // Kalau statusnya MASIH pending setelah waktu habis, kita eksekusi pembatalan!
        if (trx && trx.status === "pending") {
          console.log(
            `[EXPIRED] Order ${orderId} kadaluarsa, merilis stok kembali...`,
          );

          // 1. Matikan pengecekan SDK Pakasir di bot
          pakasir.stopWatch(orderId, totalHarga);

          // 2. BATALKAN TRANSAKSI DI SERVER PAKASIR (INI TAMBAHANNYA)
          try {
            await pakasir.cancelPayment(orderId, totalHarga);
            console.log(
              `[PAKASIR] Transaksi ${orderId} berhasil dibatalkan di server Pakasir.`,
            );
          } catch (cancelErr) {
            console.log(
              `[PAKASIR] Info: Gagal batalkan di server (mungkin sudah expired dari sananya):`,
              cancelErr.message,
            );
          }

          // 3. Update DB Transaksi KALL STORE
          await supabase
            .from("transaksi")
            .update({ status: "expired" })
            .eq("order_id", orderId);

          // 4. Hapus Pesan QRIS dan Kirim Notif
          bot.deleteMessage(chatId, msgQris.message_id).catch(() => {});
          bot
            .sendMessage(
              chatId,
              "❌ *Waktu pembayaran habis (Expired).*\nQRIS telah dihapus. Silakan order ulang dari awal jika ingin membeli.",
              {
                parse_mode: "Markdown",
              },
            )
            .catch(() => {});

          // 5. RELEASE STOK: Kembalikan akun yang dibooking jadi available
          await supabase
            .from("stok_detail")
            .update({ status: "available", keterangan: null })
            .eq("keterangan", orderId);

          // 6. Update ulang angka stok di katalog
          const { count: revertStok } = await supabase
            .from("stok_detail")
            .select("*", { count: "exact", head: true })
            .eq("kode_varian", vKode)
            .eq("status", "available");
          await supabase
            .from("varian")
            .update({ stok: revertStok || 0 })
            .eq("kode_varian", vKode);
        }
      }, WAKTU_EXPIRED);
    } catch (err) {
      console.error(err);
      bot.sendMessage(chatId, "❌ Gagal buat QRIS. Sistem pembayaran error.");
    }
  }

  bot.answerCallbackQuery(query.id).catch(() => {});
});

async function prosesUpdateProduk(chatId) {
  const state = adminState[chatId];
  if (!state) return;

  const updateData = {};
  if (state.new_nama) updateData.nama_produk = state.new_nama;
  if (state.new_kode) updateData.kode_produk = state.new_kode;

  const { error } = await supabase
    .from("produk")
    .update(updateData)
    .eq("id", state.target_id);

  if (error) {
    const cleanError = error.message.replace(/[_*`[\]]/g, "\\$&");
    let errorMsg = `❌ *Gagal mengupdate produk.*\n\n`;

    if (error.code === "23503")
      errorMsg += `⚠️ *Masalah Relasi:* Tidak bisa mengubah kode produk karena masih ada varian/stok yang menempel.\n\n*Solusi:* Aktifkan 'CASCADE UPDATE' pada relasi Foreign Key di tabel varian (Dashboard Supabase).`;
    else if (error.code === "23505")
      errorMsg += `⚠️ *Kode Duplikat:* Kode \`${state.new_kode}\` sudah digunakan oleh produk lain.`;
    else errorMsg += `Detail Error: ${cleanError}`;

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

  // 1. AMBIL AKUN YANG SUDAH KITA BOOKING DI AWAL
  const { data: listStok, error: errStok } = await supabase
    .from("stok_detail")
    .select("*")
    .eq("keterangan", orderId) // Cari berdasarkan Order ID
    .eq("status", "booked"); // Yang statusnya sedang ditahan

  if (errStok || !listStok || listStok.length < jumlahBeli) {
    return bot.sendMessage(
      chatId,
      "⚠️ Pembayaran sukses, namun terjadi kendala saat mencetak akun. Segera hubungi @admin_kallstore.",
    );
  }

  // 2. RUBAH STATUS DARI BOOKED JADI SOLD
  const idsToUpdate = listStok.map((s) => s.id);
  await supabase
    .from("stok_detail")
    .update({
      status: "sold",
      keterangan: `Terjual ke ${chatId} (Order: ${orderId})`,
    })
    .in("id", idsToUpdate);

  // 3. SUSUN TEKS AKUN
  let textAkun = "";
  listStok.forEach((s, index) => {
    textAkun += `${index + 1}. \`${s.data_akun || s.detail_stok}\`\n`;
  });

  // Perbaikan Celah 3: Ambil Varian & Produk 1x Query
  const { data: v } = await supabase
    .from("varian")
    .select("nama_varian, harga_varian, kode_produk, produk(nama_produk)")
    .eq("kode_varian", cleanKode)
    .maybeSingle();

  const namaProduk = v?.produk?.nama_produk || "DIGITAL PRODUCT";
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

  const msgStruk = `╭────〔 TRANSAKSI SUKSES 〕─
┊・Pay ID : ${orderId.replace("KALL", "")}
┊・Kode Unik : ${orderId}
┊・Nama Produk : ${namaProduk.toUpperCase()}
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
${textAkun}`;

  const msgInstruksi = `〔 *INSTRUKSI & GARANSI* 〕\n\n${listStok[0].instruksi || "Garansi aktif."}\n\n_Terima kasih telah berbelanja!_`;

  try {
    await bot.sendMessage(chatId, msgStruk, { parse_mode: "Markdown" });
    await bot.sendMessage(chatId, msgInstruksi, { parse_mode: "Markdown" });

    // Notifikasi Admin
    const ADMIN_LOG_GROUP = "-5237453936";
    const msgLog =
      `🔔 *NOTIFIKASI PENJUALAN KALL STORE*\n────────────────────\n` +
      `📦 *Produk:* ${namaProduk}\n🔹 *Varian:* ${v?.nama_varian || cleanKode}\n` +
      `🛒 *Jumlah:* ${jumlahBeli} unit\n💰 *Total:* Rp ${toRupiah(totalBayar)}\n` +
      `👤 *Buyer:* ${chatId}\n🆔 *Order:* \`${orderId}\`\n────────────────────`;

    await bot
      .sendMessage(ADMIN_LOG_GROUP, msgLog, { parse_mode: "Markdown" })
      .catch(() => {});
  } catch (err) {
    await bot.sendMessage(chatId, msgStruk.replace(/[*_`\[\]()]/g, ""));
    await bot.sendMessage(chatId, msgInstruksi.replace(/[*_`\[\]()]/g, ""));
  }
}

// ==========================================
// SISTEM PENYAPU TRANSAKSI NYANGKUT (AUTO-RECOVERY)
// ==========================================
async function bersihkanTransaksiNyangkut() {
  try {
    // 1. Tarik semua transaksi yang statusnya masih 'pending' dari database
    const { data: pendingTrx, error } = await supabase
      .from("transaksi")
      .select("*")
      .eq("status", "pending");

    if (error || !pendingTrx || pendingTrx.length === 0) return; // Aman, ga ada yang nyangkut

    const now = Date.now();
    const BATAS_WAKTU = 5 * 60 * 1000; // 5 Menit (dalam milidetik)

    for (const trx of pendingTrx) {
      // Pastikan tabel 'transaksi' lu punya kolom 'created_at' bawaan dari Supabase
      const waktuBuat = new Date(trx.created_at).getTime();

      // Jika umur transaksi sudah melebihi 10 menit
      if (now - waktuBuat > BATAS_WAKTU) {
        console.log(
          `[SWEEPER] Membersihkan transaksi nyangkut: ${trx.order_id}`,
        );

        // A. Coba batalkan di server Pakasir (abaikan kalau error)
        try {
          await pakasir.cancelPayment(trx.order_id, trx.amount);
        } catch (e) {}

        // B. Update status di DB lu jadi expired
        await supabase
          .from("transaksi")
          .update({ status: "expired" })
          .eq("order_id", trx.order_id);

        // C. RELEASE STOK: Kembalikan akun yang di-booking jadi available
        await supabase
          .from("stok_detail")
          .update({ status: "available", keterangan: null })
          .eq("keterangan", trx.order_id);

        // D. Sinkronisasi angka stok di katalog
        const { count: revertStok } = await supabase
          .from("stok_detail")
          .select("*", { count: "exact", head: true })
          .eq("kode_varian", trx.kode_varian)
          .eq("status", "available");

        await supabase
          .from("varian")
          .update({ stok: revertStok || 0 })
          .eq("kode_varian", trx.kode_varian);

        // E. Kasih tau pembelinya kalau transaksinya udah ditutup sistem
        bot
          .sendMessage(
            trx.chat_id,
            `❌ *Sistem mendeteksi pesanan Anda (${trx.order_id}) telah melewati batas waktu 5 menit dan dibatalkan.*`,
            {
              parse_mode: "Markdown",
            },
          )
          .catch(() => {});
      }
    }
  } catch (err) {
    console.error("[SWEEPER] Error:", err.message);
  }
}

async function eksekusiAmbilStok(chatId, kodeVarian, qty) {
  // 1. Tarik stok yang statusnya masih 'available'
  const { data: listStok, error: errStok } = await supabase
    .from("stok_detail")
    .select("*")
    .eq("kode_varian", kodeVarian)
    .eq("status", "available")
    .order("id", { ascending: true })
    .limit(qty);

  if (errStok || !listStok || listStok.length < qty) {
    const sisa = listStok ? listStok.length : 0;
    return bot.sendMessage(
      chatId,
      `❌ *Stok tidak cukup!*\nHanya tersedia ${sisa} akun untuk varian \`${kodeVarian}\`.`,
      { parse_mode: "Markdown", reply_markup: { remove_keyboard: true } },
    );
  }

  // 2. Ubah status stok menjadi 'sold'
  const idsToTake = listStok.map((s) => s.id);
  await supabase
    .from("stok_detail")
    .update({
      status: "sold",
      keterangan: "Diambil manual oleh Admin (Free)",
    })
    .in("id", idsToTake);

  // 3. Sinkronisasi angka stok di katalog
  const { count: sisaStok } = await supabase
    .from("stok_detail")
    .select("*", { count: "exact", head: true })
    .eq("kode_varian", kodeVarian)
    .eq("status", "available");

  await supabase
    .from("varian")
    .update({ stok: sisaStok || 0 })
    .eq("kode_varian", kodeVarian);

  // 4. Susun pesan berisi data akun
  let textAkun = `✅ *BERHASIL AMBIL STOK GRATIS*\n──────────────\n📦 *Varian:* \`${kodeVarian}\`\n🛒 *Jumlah:* ${qty} akun\n──────────────\n\n`;

  listStok.forEach((s, idx) => {
    textAkun += `*Akun ${idx + 1}:*\n\`${s.data_akun}\`\n\n`;
  });

  textAkun += `_Sisa stok di katalog otomatis berkurang menjadi ${sisaStok || 0}._`;

  return bot.sendMessage(chatId, textAkun, {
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

// 1. Jalankan fungsi sapu-sapu SATU KALI setiap kali bot baru di-start/restart
bersihkanTransaksiNyangkut();

setInterval(bersihkanTransaksiNyangkut, 300000);

console.log("🚀 KALL STORE SYSTEM READY");

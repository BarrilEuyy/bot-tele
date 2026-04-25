require('dotenv').config();
const TelegramBot = require('node-telegram-bot-api');
const { createClient } = require('@supabase/supabase-js');

const bot = new TelegramBot(process.env.BOT_TOKEN, { polling: true });
const supabase = createClient(process.env.SB_URL, process.env.SB_KEY);

// ID Admin (Bisa tambah banyak)
const ADMIN_IDS = [6113803799]; 
const isAdmin = (id) => ADMIN_IDS.includes(id);

const userCart = {};

// --- FUNGSI UTAMA: GENERATE KATALOG ---
async function sendKatalog(chatId, page = 1, messageId = null) {
    const limit = 10; 
    const offset = (page - 1) * limit;

    const { data: products, count, error } = await supabase
        .from('produk')
        .select('*', { count: 'exact' })
        .order('id', { ascending: true })
        .range(offset, offset + limit - 1);

    if (error || !products) return;

    const totalPages = Math.ceil(count / limit);

    // --- Header & List ---
    let caption = `✨ ────────────── ✨\n`;
    caption += `💎   *KALL STORE CATALOG* 💎\n`;
    caption += `✨ ────────────── ✨\n\n`;

    const keyboardButtons = [];
    let numericRow = [];

    for (let i = 0; i < products.length; i++) {
        const p = products[i];
        const globalIndex = offset + i + 1;
        const { data: vData } = await supabase.from('varian').select('stok').eq('kode_produk', p.kode_produk);
        const totalStok = vData ? vData.reduce((acc, curr) => acc + (curr.stok || 0), 0) : 0;

        let icon = p.nama_produk.toLowerCase().includes("netflix") ? "📺" : "📦";
        caption += `${icon} *[ ${globalIndex} ]* ${p.nama_produk.toUpperCase()}\n`;
        caption += `└─ 🛒 Total Ready: \`${totalStok}\` unit\n\n`;
        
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
        if (page > 1) navRow.push({ text: "⬅️ Prev", callback_data: `listpage_${page - 1}` });
        navRow.push({ text: `Hal ${page}/${totalPages}`, callback_data: "no_func" });
        if (page < totalPages) navRow.push({ text: "Next ➡️", callback_data: `listpage_${page + 1}` });
        inlineButtons.push(navRow);
    }

    if (messageId) {
        // Edit teks katalog utama
        await bot.editMessageText(caption, {
            chat_id: chatId,
            message_id: messageId,
            parse_mode: 'Markdown',
            reply_markup: { inline_keyboard: inlineButtons }
        }).catch(() => {});
        
        // UPDATE INSTRUKSI (Jangan di-delete, tapi di-edit agar keyboard tetap nempel)
        if (userCart[chatId + "_last_nav"]) {
            bot.editMessageText(`📍 *Halaman ${page}* | Pilih nomor produk:`, {
                chat_id: chatId,
                message_id: userCart[chatId + "_last_nav"],
                parse_mode: 'Markdown',
                reply_markup: { keyboard: keyboardButtons, resize_keyboard: true } // Kirim ulang keyboard di sini
            }).catch(() => {
                // Jika gagal edit (misal pesan terhapus manual), kirim baru
                bot.sendMessage(chatId, `📍 *Halaman ${page}* | Pilih nomor produk:`, {
                    parse_mode: 'Markdown',
                    reply_markup: { keyboard: keyboardButtons, resize_keyboard: true }
                }).then(m => userCart[chatId + "_last_nav"] = m.message_id);
            });
        }
    } else {
        // Tampilan Pertama
        bot.sendMessage(chatId, caption, {
            parse_mode: 'Markdown',
            reply_markup: { inline_keyboard: inlineButtons }
        });

        bot.sendMessage(chatId, "📍 *Pilih nomor produk pada keyboard:*", {
            parse_mode: 'Markdown',
            reply_markup: { keyboard: keyboardButtons, resize_keyboard: true }
        }).then(m => {
            userCart[chatId + "_last_nav"] = m.message_id;
        });
    }
}

// --- HANDLER: MESSAGE ---
bot.on('message', async (msg) => {
    const text = msg.text;
    const chatId = msg.chat.id;

    if (text === '/start') {
        return bot.sendMessage(chatId, "✨ *KALL STORE* — _Premium Digital Provider_\nReady stock, kirim otomatis 24/7.", { 
            parse_mode: 'Markdown', 
            reply_markup: {
                keyboard: [[{ text: "🏷️ List Produk" }, { text: "🎟️ Voucher" }], [{ text: "📁 Laporan Stok" }]],
                resize_keyboard: true
            }
        });
    }

    if (text === '🏷️ List Produk') {
        return await sendKatalog(chatId, 1);
    }

    // Logika Klik Angka (1, 2, 3...)
    if (!isNaN(text) && parseInt(text) > 0) {
        const index = parseInt(text) - 1;
        const { data: products } = await supabase.from('produk').select('*').order('id', { ascending: true });
        
        if (products && products[index]) {
            // Cukup hapus referensi ID, jangan deleteMessage agar keyboard tidak hilang
            delete userCart[chatId + "_last_nav"];

            const p = products[index];
            const { data: variants } = await supabase.from('varian').select('*').eq('kode_produk', p.kode_produk);

            let vText = `🛍️ *PRODUCT DETAIL*\n──────────────\n`;
            vText += `*Name:* ${p.nama_produk}\n*Info:* Ready stock & Warranty\n──────────────\n\n`;
            vText += `*AVAILABLE VARIATION:*\n`;

            const vButtons = [];
            if (variants) {
                variants.forEach(v => {
                    vText += `▫️ ${v.nama_varian} — Rp${v.harga_varian.toLocaleString()} (Stok: ${v.stok})\n`;
                    vButtons.push([{ text: `Select: ${v.nama_varian}`, callback_data: `vpay_${v.kode_varian}` }]);
                });
            }
            // Kirim detail produk (Keyboard angka tetap akan ada di bawah)
            bot.sendMessage(chatId, vText, { 
                parse_mode: 'Markdown', 
                reply_markup: { inline_keyboard: vButtons } 
            });
        }
    }

    // --- AREA ADMIN ---
    if (!isAdmin(chatId)) return;

    // ➕ Tambah Produk Induk: /addp [nama] [kode]
    if (text?.startsWith('/addp ')) {
        const [_, nama, kode] = text.split(' ');
        if (!nama || !kode) return bot.sendMessage(chatId, "❌ Format: `/addp [nama] [kode]`");
        
        const { error } = await supabase.from('produk').insert([{ 
            nama_produk: nama.replace(/-/g, ' '), 
            kode_produk: kode.toLowerCase() 
        }]);
        bot.sendMessage(chatId, error ? `❌ Error: ${error.message}` : `✅ Produk *${nama}* berhasil dibuat!`, {parse_mode:'Markdown'});
    }

    // 🗑️ Hapus Produk: /delp [kode]
    if (text?.startsWith('/delp ')) {
        const kode = text.split(' ')[1];
        const { error } = await supabase.from('produk').delete().eq('kode_produk', kode.toLowerCase());
        bot.sendMessage(chatId, error ? `❌ Gagal` : `🗑️ Produk *${kode}* & variannya dihapus!`);
    }

    // ➕ Tambah Varian & Stok: /addv [kode_prod] [nama_varian] [harga] [stok] [kode_varian]
    if (text?.startsWith('/addv ')) {
        const [_, kodeP, namaV, harga, stok, kodeV] = text.split(' ');
        const { error } = await supabase.from('varian').insert([{ 
            kode_produk: kodeP.toLowerCase(), 
            nama_varian: namaV.replace(/-/g, ' '), 
            harga_varian: parseInt(harga), 
            stok: parseInt(stok),
            kode_varian: kodeV.toLowerCase() 
        }]);
        bot.sendMessage(chatId, error ? `❌ Gagal` : `✅ Varian *${namaV}* (Stok: ${stok}) masuk ke *${kodeP}*!`);
    }

    // 📦 Update Stok Varian: /stok [kode_varian] [jumlah]
    if (text?.startsWith('/stok ')) {
        const [_, kodeV, jml] = text.split(' ');
        const { error } = await supabase.from('varian').update({ stok: parseInt(jml) }).eq('kode_varian', kodeV.toLowerCase());
        bot.sendMessage(chatId, error ? `❌ Gagal` : `📦 Stok varian *${kodeV}* disetel ke: ${jml}`);
    }
});

// --- HANDLER: CALLBACK QUERY ---
bot.on('callback_query', async (query) => {
    const data = query.data;
    const chatId = query.message.chat.id;
    const messageId = query.message.message_id;

    // Helper: Fungsi untuk merender tampilan Checkout/Detail Pesanan
    const renderDetail = async (v, qty) => {
        const total = v.harga_varian * qty;
        let dText = `🛒 *ORDER CONFIRMATION*\n──────────────\n`;
        dText += `*Item* : ${v.produk.nama_produk}\n`;
        dText += `*Type* : ${v.nama_varian}\n`;
        dText += `*Price* : Rp ${v.harga_varian.toLocaleString()}\n`;
        dText += `──────────────\n`;
        dText += `*Quantity* : ${qty}x\n`;
        dText += `*Total* : *Rp ${total.toLocaleString()}*\n`;
        dText += `──────────────\n`;
        dText += `_Status: Menunggu Pembayaran_`;

        await bot.editMessageText(dText, {
            chat_id: chatId,
            message_id: messageId,
            parse_mode: 'Markdown',
            reply_markup: {
                inline_keyboard: [
                    [
                        { text: "➖", callback_data: `qty_min_${v.kode_varian}` },
                        { text: `⚡ ${qty}`, callback_data: "no_func" },
                        { text: "➕", callback_data: `qty_plus_${v.kode_varian}` }
                    ],
                    [
                        { text: "💳 Buy Now (QRIS)", callback_data: `pay_p_${v.kode_varian}` },
                        { text: "💰 Pay with Saldo", callback_data: `buy_s_${v.kode_varian}` }
                    ],
                    [{ text: "« Back to Options", callback_data: `back_to_${v.produk.kode_produk}` }]
                ]
            }
        }).catch(() => {});
    };

    // 1. Logika Pagination (Next/Prev)
    if (data.startsWith('listpage_')) {
        await sendKatalog(chatId, parseInt(data.split('_')[1]), messageId);
    } 

    // 2. Pilih Varian (vpay_)
    else if (data.startsWith('vpay_')) {
        const { data: v } = await supabase
            .from('varian')
            .select('*, produk(nama_produk, kode_produk)')
            .eq('kode_varian', data.split('_')[1])
            .single();
        
        if (v) {
            userCart[chatId] = 1; // Reset jumlah beli jadi 1
            await renderDetail(v, 1);
        }
    } 

    // 3. Logika Tombol Plus/Min (qty_)
    else if (data.startsWith('qty_')) {
        const [_, act, kodeVarian] = data.split('_');
        const { data: v } = await supabase
            .from('varian')
            .select('*, produk(nama_produk, kode_produk)')
            .eq('kode_varian', kodeVarian)
            .single();

        if (v) {
            if (!userCart[chatId]) userCart[chatId] = 1;

            if (act === 'plus') {
                // Cek stok varian, bukan stok produk induk
                if (userCart[chatId] < v.stok) {
                    userCart[chatId]++;
                } else {
                    return bot.answerCallbackQuery(query.id, { text: "❌ Stok sudah maksimal!", show_alert: true });
                }
            } else if (act === 'min') {
                if (userCart[chatId] > 1) userCart[chatId]--;
            }
            
            await renderDetail(v, userCart[chatId]);
        }
    }

    // 4. Kembali ke List Varian (back_to_)
    else if (data.startsWith('back_to_')) {
        const kodeProdukInduk = data.split('_')[2];
        const { data: p } = await supabase.from('produk').select('*').eq('kode_produk', kodeProdukInduk).single();
        const { data: variants } = await supabase.from('varian').select('*').eq('kode_produk', kodeProdukInduk);
        
        if (p && variants) {
            let vText = `🛍️ *PRODUCT DETAIL*\n──────────────\n`;
            vText += `*Name:* ${p.nama_produk}\n`;
            vText += `*Info:* Ready stock & Warranty\n──────────────\n\n`;
            vText += `*AVAILABLE VARIATION:*\n`;

            const vButtons = variants.map(v => {
                vText += `▫️ ${v.nama_varian} — Rp${v.harga_varian.toLocaleString()} (Stok: ${v.stok})\n`;
                return [{ text: `Select: ${v.nama_varian}`, callback_data: `vpay_${v.kode_varian}` }];
            });

            await bot.editMessageText(vText, {
                chat_id: chatId,
                message_id: messageId,
                parse_mode: 'Markdown',
                reply_markup: { inline_keyboard: vButtons }
            }).catch(() => {});
        }
    }

    bot.answerCallbackQuery(query.id).catch(() => {});
});

console.log("🚀 KALL STORE SIGNATURE ACTIVE");
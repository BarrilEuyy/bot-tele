// modules/payment.js
const axios = require("axios");
const QRCode = require("qrcode");

const PAKASIR_API_KEY = process.env.PAKASIR_API_KEY; // Ambil dari .env
const PAKASIR_PROJECT_SLUG = process.env.PAKASIR_PROJECT_SLUG; // Ambil dari .env

// Fungsi membuat transaksi ke Pakasir
const createPakasirTransaction = async (orderId, amount) => {
  try {
    const response = await axios.post(
      "https://app.pakasir.com/api/transactioncreate/qris",
      {
        project: PAKASIR_PROJECT_SLUG,
        order_id: orderId,
        amount: amount,
        api_key: PAKASIR_API_KEY,
      },
    );

    return response.data.payment; // Berisi payment_number (QR String)
  } catch (error) {
    console.error("Pakasir API Error:", error.response?.data || error.message);
    throw error;
  }
};

// Fungsi mengubah QR String menjadi Buffer Gambar (hemat RAM daripada simpan file)
const generateQRBuffer = async (qrString) => {
  return await QRCode.toBuffer(qrString);
};

module.exports = { createPakasirTransaction, generateQRBuffer };

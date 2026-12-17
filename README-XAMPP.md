# Menjalankan MahadMoney di XAMPP

1. Ekstrak folder `mahadmoney` ke direktori `htdocs` pada instalasi XAMPP kamu:
   - Windows: `C:\xampp\htdocs\mahadmoney`
   - Linux/macOS: `/opt/lampp/htdocs/mahadmoney` atau `/Applications/XAMPP/htdocs/mahadmoney`
2. Buka **XAMPP Control Panel**, lalu klik **Start** pada modul **Apache**.
3. Buka browser dan akses:
   `http://localhost/mahadmoney/`
4. Seluruh data tersimpan otomatis di `localStorage` browser lokal (atau Firestore jika `FIREBASE_CONFIG` di `app.js` diisi).
5. Untuk menghapus/mereset transaksi yang salah input:
   - Di halaman **Catat**: klik **Reset Input** untuk mengosongkan tulisan/form sebelum disimpan, atau klik **Hapus** pada daftar **Hari Ini**.
   - Di halaman **Riwayat**: klik tombol **Hapus** pada transaksi tertentu atau **Reset Transaksi** untuk menghapus semua riwayat transaksi dan menulis ulang dari awal.

- **Riwayat & Kalender (v12):** Setiap tanggal pada kalender sudah berupa tombol interaktif dan dilengkapi **Diagram Statistik Menara Pengeluaran** sesuai uang yang dikeluarkan pada hari tersebut.

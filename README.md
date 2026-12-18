# Berlinbet

## Cihazlar arası eşitleme kurulumu

1. Supabase projesinde **SQL Editor → New query** bölümünde `supabase-setup.sql` dosyasının içeriğini çalıştır.
2. **Authentication → URL Configuration** altında Site URL ve Redirect URLs alanlarına `https://mustafatas6556-ui.github.io/berlinbet/` ekle.
3. **Project Settings → API** bölümündeki Project URL ve `anon`/publishable key değerlerini `supabase-config.js` dosyasındaki boş alanlara yaz. `service_role` anahtarını kullanma veya paylaşma.
4. `supabase-config.js` değişikliğini depoya kaydet ve Pages dağıtımının tamamlanmasını bekle.
5. Siteyi açıp e-posta ve şifreyle hesap oluştur. Diğer cihazlarda aynı hesapla giriş yap.

Kullanıcı verileri `berlinbet_user_state` tablosunda tutulur. Row Level Security her kullanıcının yalnızca kendi verisini okuyup değiştirmesini sağlar. Mevcut cihazdaki yerel veriler, o hesapta henüz bulut kaydı yoksa ilk girişte aktarılır.
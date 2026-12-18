# Berlinbet

## Cihazlar arası eşitleme kurulumu

1. Supabase projesinde **SQL Editor → New query** bölümünde `supabase-setup.sql` dosyasının içeriğini çalıştır.
2. **Authentication → URL Configuration** altında Site URL ve Redirect URLs alanlarına `https://mustafatas6556-ui.github.io/berlinbet/` ekle.
3. **Project Settings → API** bölümündeki Project URL ve `anon`/publishable key değerlerini `supabase-config.js` dosyasındaki boş alanlara yaz. `service_role` anahtarını kullanma veya paylaşma.
4. `supabase-config.js` değişikliğini depoya kaydet ve Pages dağıtımının tamamlanmasını bekle.
5. Siteyi açıp e-posta ve şifreyle hesap oluştur. Diğer cihazlarda aynı hesapla giriş yap.

Kullanıcı verileri `berlinbet_user_state` tablosunda tutulur. Row Level Security her kullanıcının yalnızca kendi verisini okuyup değiştirmesini sağlar. Mevcut cihazdaki yerel veriler, o hesapta henüz bulut kaydı yoksa ilk girişte aktarılır.

## Ortak parolayla site erişimini koruma

GitHub Pages siteyi parola ile korumaz. Parola koruması için site Netlify üzerinden yayınlanmalı ve eski GitHub Pages yayını kapatılmalıdır.

1. Netlify'da **Add new site → Import an existing project → GitHub** yoluyla `mustafatas6556-ui/berlinbet` deposunu bağla ve `(root)` dalını seç.
2. Netlify site ayarlarında **Environment variables** bölümüne `BERLINBET_SITE_PASSWORD` adında değişken ekle. En az 16 karakterli, tahmin edilmesi zor bir parola kullan; bunu repoya veya sohbete koyma.
3. Siteyi yeniden dağıt. Netlify Edge Function tüm sayfa ve varlık isteklerini parola oturumu olmadan engeller; oturum çerezi 7 gün geçerlidir.
4. Netlify adresinde parola ekranının çalıştığını doğruladıktan sonra GitHub deposunda **Settings → Pages → Build and deployment → Source → None** seçerek eski herkese açık GitHub Pages adresini kapat.

Deponun kendisi Public kaldığı sürece HTML/JavaScript kaynak kodu GitHub'da görünür; parola koruması yayınlanan Netlify sitesine erişimi kısıtlar, kaynak kodunu gizlemez.
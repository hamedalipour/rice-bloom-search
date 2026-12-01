
echo "===== DISCOVERY ====="
ls -la /usr/bin/node* 2>&1
ls -la /home/hvlqdssn/nodevenv 2>/dev/null || echo "no nodevenv"
find /home/hvlqdssn/.cpanel -maxdepth 4 -type f 2>/dev/null | head -30
find /home/hvlqdssn -maxdepth 4 -iname '*passenger*' -o -maxdepth 4 -iname '*nodejs*' 2>/dev/null | head -30
cat /home/hvlqdssn/apps/atre-api/panel/.htaccess 2>/dev/null || echo "no panel .htaccess"
ls -la /home/hvlqdssn/apps/atre-api/panel | head -20
echo "===== END ====="
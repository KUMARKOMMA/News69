import os, unittest
from unittest.mock import patch
from config import load_config
from app import create_app
from services.telegram import TelegramService
from services.cache import MemoryTTLCache
class ServiceOriginTests(unittest.TestCase):
 def test_configurable_origins_and_service_wiring(self):
  with patch.dict(os.environ,{'NEWS69_BOT_ORIGIN':'https://bot.example/','ADMIN_ORIGIN':'https://site.example/'},clear=True):
   config=load_config(read_dotenv=False)
   self.assertEqual(config['NEWS69_BOT_ORIGIN'],'https://bot.example')
   self.assertEqual(config['ADMIN_ORIGIN'],'https://site.example')
   app=create_app({'TESTING':True})
   self.assertEqual(app.extensions['market_services']['telegram'].bot_origin,'https://bot.example')
 def test_reject_unsafe_origins(self):
  for origin in ['http://bot.example','https://user:pass@bot.example','https://bot.example/path','https://bot.example?key=value']:
   with patch.dict(os.environ,{'NEWS69_BOT_ORIGIN':origin},clear=True):
    with self.assertRaises(ValueError):load_config(read_dotenv=False)
 def test_feed_uses_selected_bot(self):
  svc=TelegramService(MemoryTTLCache(),bot_origin='https://newbot.example')
  with patch('services.telegram.fetch',return_value=b'{"channel":"news69k","status":"ok","items":[]}') as fetch:
   self.assertEqual(svc.load(None)['status'],'ok')
   self.assertEqual(fetch.call_args.args[0],'https://newbot.example/public/news69-channel')

 def test_owner_login_link_uses_new_bot(self):
  app=create_app({'TESTING':True,'NEWS69_BOT_ORIGIN':'https://newbot.example'})
  page=app.test_client().get('/admin').text
  self.assertIn('https://newbot.example/owner/news69-login',page)
  self.assertNotIn('https://telegram-bot-multi-user.onrender.com/owner/news69-login',page)

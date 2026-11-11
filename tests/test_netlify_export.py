"""Check that legacy export is read-only and excludes unrelated bot data."""
import importlib.util
import json
import unittest
from sqlalchemy import create_engine, MetaData, Table, Column, Text, select, event

spec=importlib.util.spec_from_file_location('legacy_export','scripts/export_legacy_news69.py')
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)

class LegacyExportTests(unittest.TestCase):
    def test_scoped_read_only_export(self):
        engine=create_engine('sqlite:///:memory:');meta=MetaData()
        cache=Table('market_cache',meta,Column('key',Text,primary_key=True),Column('payload',Text))
        private=Table('users',meta,Column('name',Text))
        meta.create_all(engine)
        with engine.begin() as connection:
            connection.execute(cache.insert(),[{'key':'news69:control:v1','payload':json.dumps({'sources':[],'settings':{},'policies':{}})},{'key':'unrelated-private-cache','payload':'"PRIVATE_SENTINEL"'}])
            connection.execute(private.insert(),{'name':'PRIVATE_SENTINEL'})
        statements=[]
        def capture(conn,cursor,statement,parameters,context,many):statements.append(statement)
        event.listen(engine,'before_cursor_execute',capture)
        with engine.connect() as connection:
            data=module.export(connection)
            self.assertEqual(len(connection.execute(select(private)).all()),1)
        self.assertEqual(data['format'],'news69-migration-v2')
        self.assertNotIn('PRIVATE_SENTINEL',json.dumps(data))
        self.assertEqual(data['email']['subscribers'],[])
        self.assertFalse(any(s.lstrip().upper().startswith(('INSERT','UPDATE','DELETE','CREATE','DROP','ALTER')) for s in statements))

if __name__=='__main__':unittest.main()

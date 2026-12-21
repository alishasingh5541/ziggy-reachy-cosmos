"""Four local acceptance checks. Uses no camera, network, resident data or model weights."""
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parent/'companion'))
from care_profile import CareStore, Profile
from companion import route_speech
from gemini_fallback import local_public_lookup
from document_reading import response
from safety import Assessment, SafetyController


class CompanionCases(unittest.TestCase):
    def test_question_in_hindi_only_when_addressed(self):
        question='आज कहाँ जा सकती हूँ?'
        self.assertEqual(route_speech(question,'Ziggy',None,None,language='hi')['kind'],'ignored')
        r=route_speech('Hi Ziggy, '+question,'Ziggy',None,None,language='hi')
        self.assertEqual((r['kind'],r['transcript']),('question',question))
        self.assertIn('Public local events and activities in Portland, OR',local_public_lookup(question, 'Portland, OR','2026-01-02'))
        self.assertIsNone(local_public_lookup(question+' मेरा पता भी भेजना', 'Portland, OR','2026-01-02'))

    def test_read_deadline_and_refer_tax_decisions(self):
        lines=[dict(text='IRS Notice. Respond by June 15.',x=.10,y=.30,right=.9,top=.6)]
        state,spoken=response('readable',lines,'en_US')
        self.assertEqual(state,'readable');self.assertIn('June 15',spoken);self.assertIn('tax accountant',spoken)
        lines[0]['right']=.997
        state,spoken=response('readable',lines,'en_US')
        self.assertEqual(state,'partial');self.assertNotIn('June 15',spoken)

    def test_fall_reassurance_help_and_no_answer(self):
        for answer,expected in [('okay','resolved'),('help','alert'),(None,'alert')]:
            clock=[1000.]
            with tempfile.TemporaryDirectory() as tmp:
                s=SafetyController(Path(tmp)/'safety.json',clock=lambda:clock[0]);s.enable(True)
                i=s.assess(Assessment(verdict='possible',evidence='A possible staged fall.',check_in_level='direct'),999,1000)['incident']
                s.delivered(i['id'],i['announcement_id'])
                if answer:s.respond(i['id'],answer)
                else:
                    clock[0]+=90;i=s.snapshot()['incident'];self.assertEqual(i['attempt'],2)
                    s.delivered(i['id'],i['announcement_id']);clock[0]+=90
                self.assertEqual(s.snapshot()['incident']['state'],expected)
                self.assertFalse(s.snapshot()['external_notifications'])

    def test_confirmed_spanish_reminder_and_scoped_acknowledgment(self):
        now=datetime(2026,1,2,20,0,tzinfo=timezone.utc).timestamp()
        with tempfile.TemporaryDirectory() as tmp:
            care=CareStore(Path(tmp)/'care.json',clock=lambda:now)
            care.save(Profile(time_zone='UTC',reminder_locale='es_ES',reminders=[dict(label='medicación de la tarde',at='20:00')]))
            item,=care.due()
            self.assertEqual(item['locale'],'es_ES');self.assertIn('este es tu recordatorio',item['text'])
            self.assertEqual(care.due(),[]);self.assertIsNone(care.acknowledge_spoken('recibido',now))
            care.mark_spoken(item['id']);self.assertIsNone(care.acknowledge_spoken('hola',now))
            self.assertEqual(care.acknowledge_spoken('Recibido.',now),item['id'])
            self.assertEqual(CareStore(care.path).deliveries[item['id']]['state'],'dismissed')


if __name__=='__main__':
    unittest.main()

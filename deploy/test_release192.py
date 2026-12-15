import unittest
from tempfile import TemporaryDirectory
from pathlib import Path
from unittest.mock import patch
import release192 as release


class Poller(unittest.TestCase):
    def test_skipped_publish_is_not_approval(self):
        sha = 'f'*40
        merge = dict(merged_at='now',merge_commit_sha=sha,base=dict(repo=dict(full_name=release.REPO),ref=release.BRANCH))
        run = dict(id=123,run_attempt=1,head_sha=sha,path=release.WORKFLOW,conclusion='success')
        for result,expected in [('skipped',False),('failure',False),('success',True)]:
            jobs = [dict(name='build',conclusion='success'),dict(name='functional',conclusion='success'),dict(name='publish',conclusion=result)]
            with patch.object(release,'github',side_effect=[[merge],{'workflow_runs':[run]},{'jobs':jobs}]):
                self.assertIs(release.approved(sha),expected)

    def test_deployment_status_requires_our_unique_completed_row(self):
        title = 'unique'
        row = dict(title=title, status='done', composeId=release.TARGET)
        for rows, expected in [([], False), ([dict(row,title='old')], False),
                               ([dict(row,status='running')], False), ([row], True)]:
            self.assertEqual(release.deployed(rows,title), expected)
        for rows in [[row,row], [dict(row,status='error')], [dict(row,composeId='other')]]:
            with self.assertRaises(release.ImagePolicyError): release.deployed(rows,title)

    def test_stale_head_never_writes(self):
        with TemporaryDirectory() as tmp, patch.object(release,'revision',side_effect=['a'*40,'b'*40]), patch.object(release,'approved',return_value=True), patch.object(release,'image_for',return_value='image'), patch.object(release,'current',return_value={'composeFile':'old'}), patch.object(release,'candidate',return_value='new'), patch.object(release,'panel') as panel:
            with self.assertRaisesRegex(release.ImagePolicyError,'superseded'): release.once(True,Path(tmp))
            panel.assert_not_called()
            self.assertFalse((Path(tmp)/'pending').exists())

    def test_deploy_failure_keeps_previous_spec(self):
        old={'composeFile':'old'}; new={'composeFile':'new'}
        with TemporaryDirectory() as tmp, patch.object(release,'revision',return_value='a'*40), patch.object(release,'approved',return_value=True), patch.object(release,'image_for',return_value='image'), patch.object(release,'current',side_effect=[old,new]), patch.object(release,'candidate',return_value='new'), patch.object(release,'panel',side_effect=[True,OSError('queue unavailable')]) as panel:
            with patch.object(Path,'is_file',return_value=True), self.assertRaises(OSError): release.once(True,Path(tmp))
            self.assertEqual([c.args[0] for c in panel.call_args_list],['update','deploy'])
            self.assertEqual(release.json.loads((Path(tmp)/'pending').read_text())['previous'],'old')

from release192 import candidate, ImagePolicyError, PACKAGE, SHAPE
from hashlib import sha256


class Policy(unittest.TestCase):
    def setUp(self):
        self.old = 'local/frontend-192@sha256:' + '0'*64
        self.new = PACKAGE + '@sha256:' + '1'*64
        self.body = 'services:\n  frontend192:\n    image: ' + self.old + '\n    volumes: [license:/app/license.key:ro]\n'
        self.pin = sha256(self.body.replace(self.old, '<PIN>').encode()).hexdigest()

    def test_changes_only_image(self):
        self.assertEqual(candidate(self.body,self.new,self.pin),self.body.replace(self.old,self.new))

    def test_denies_mount_drift_even_with_valid_digest(self):
        with self.assertRaises(ImagePolicyError):
            candidate(self.body.replace(':ro', ':rw'),self.new,self.pin)

    def test_denies_other_repository_and_moving_tag(self):
        for image in [self.new.replace('004','003'), PACKAGE + ':latest']:
            with self.assertRaises(ImagePolicyError): candidate(self.body,image,self.pin)

    def test_fixture_is_not_production(self):
        with self.assertRaises(ImagePolicyError): candidate(self.body,self.new,SHAPE)

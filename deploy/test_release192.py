import unittest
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
